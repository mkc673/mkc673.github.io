// Unified room transport:
// - Uses Supabase Realtime (Broadcast + Presence) when SUPABASE_URL & SUPABASE_ANON_KEY are set.
// - Falls back to browser BroadcastChannel for instant local multi-tab testing.

(function () {
  function sortPeers(peers) {
    return peers.slice().sort((a, b) => {
      if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
      return a.id.localeCompare(b.id);
    });
  }

  function createSupabaseTransport({ url, key, roomCode, player, onBroadcast, onPresence, onStatus }) {
    const client = window.supabase.createClient(url, key, {
      realtime: { params: { eventsPerSecond: 10 } },
    });

    const channel = client.channel(`morgans-run:${roomCode}`, {
      config: {
        broadcast: { self: true },
        presence: { key: player.id },
      },
    });

    function emitPresence() {
      const state = channel.presenceState();
      const peers = [];
      for (const entries of Object.values(state)) {
        if (entries && entries.length > 0) {
          // Take the latest entry for each presence key
          const p = entries[entries.length - 1];
          peers.push({
            id: p.id,
            name: p.name,
            joinedAt: p.joinedAt,
            avatar: p.avatar || null,
          });
        }
      }
      onPresence(sortPeers(peers));
    }

    channel
      .on("broadcast", { event: "msg" }, ({ payload }) => {
        if (payload && payload.event) {
          onBroadcast(payload.event, payload.data);
        }
      })
      .on("presence", { event: "sync" }, emitPresence);

    channel.subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        await channel.track({
          id: player.id,
          name: player.name,
          joinedAt: player.joinedAt,
          avatar: player.avatar || null,
        });
        onStatus("connected", "Online (Supabase)");
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        onStatus("error", "Connection error");
      } else if (status === "CLOSED") {
        onStatus("disconnected", "Disconnected");
      }
    });

    return {
      mode: "supabase",
      send(event, data) {
        channel.send({
          type: "broadcast",
          event: "msg",
          payload: { event, data },
        });
      },
      async disconnect() {
        try {
          await channel.untrack();
          await client.removeChannel(channel);
        } catch (_) {
          // ignore cleanup errors
        }
      },
    };
  }

  function createLocalTransport({ roomCode, player, onBroadcast, onPresence, onStatus }) {
    const bc = new BroadcastChannel(`morgans-run:${roomCode}`);
    const peers = new Map();
    peers.set(player.id, { ...player, lastSeen: Date.now() });

    function notifyPresence() {
      const list = Array.from(peers.values()).map(({ id, name, joinedAt, avatar }) => ({
        id,
        name,
        joinedAt,
        avatar: avatar || null,
      }));
      onPresence(sortPeers(list));
    }

    function sendPresence(type) {
      bc.postMessage({
        _sys: type,
        peer: {
          id: player.id,
          name: player.name,
          joinedAt: player.joinedAt,
          avatar: player.avatar || null,
        },
      });
    }

    bc.onmessage = (e) => {
      const msg = e.data;
      if (!msg) return;

      if (msg._sys === "hello") {
        const existed = peers.has(msg.peer.id);
        peers.set(msg.peer.id, { ...msg.peer, lastSeen: Date.now() });
        sendPresence("ack");
        if (!existed) notifyPresence();
        return;
      }

      if (msg._sys === "ack" || msg._sys === "heartbeat") {
        const existed = peers.has(msg.peer.id);
        peers.set(msg.peer.id, { ...msg.peer, lastSeen: Date.now() });
        if (!existed) notifyPresence();
        return;
      }

      if (msg._sys === "bye") {
        if (peers.delete(msg.peer.id)) {
          notifyPresence();
        }
        return;
      }

      if (msg._sys === "broadcast") {
        onBroadcast(msg.event, msg.data);
      }
    };

    const heartbeatId = setInterval(() => {
      peers.set(player.id, { ...player, lastSeen: Date.now() });
      sendPresence("heartbeat");

      const now = Date.now();
      let changed = false;
      for (const [id, p] of peers.entries()) {
        if (id !== player.id && now - p.lastSeen > 6000) {
          peers.delete(id);
          changed = true;
        }
      }
      if (changed) notifyPresence();
    }, 2000);

    const handleUnload = () => sendPresence("bye");
    window.addEventListener("beforeunload", handleUnload);

    // Announce presence right away
    sendPresence("hello");
    setTimeout(() => {
      onStatus("connected", "Local Tab Mode");
      notifyPresence();
    }, 50);

    return {
      mode: "local",
      send(event, data) {
        bc.postMessage({ _sys: "broadcast", event, data });
        // Mirror Supabase's self: true behavior
        setTimeout(() => onBroadcast(event, data), 0);
      },
      disconnect() {
        clearInterval(heartbeatId);
        window.removeEventListener("beforeunload", handleUnload);
        sendPresence("bye");
        bc.close();
      },
    };
  }

  window.createRoomTransport = function (options) {
    const cfg = window.MORGANS_RUN_CONFIG || {};
    const hasSupabase =
      Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_URL.trim()) &&
      Boolean(cfg.SUPABASE_ANON_KEY && cfg.SUPABASE_ANON_KEY.trim()) &&
      Boolean(window.supabase);

    if (hasSupabase) {
      return createSupabaseTransport({
        ...options,
        url: cfg.SUPABASE_URL.trim(),
        key: cfg.SUPABASE_ANON_KEY.trim(),
      });
    }
    return createLocalTransport(options);
  };
})();
