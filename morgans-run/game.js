(function () {
  // --- Constants & Deck Helpers ---
  const SUITS = [
    { symbol: "♠", name: "spades", color: "black" },
    { symbol: "♥", name: "hearts", color: "red" },
    { symbol: "♦", name: "diamonds", color: "red" },
    { symbol: "♣", name: "clubs", color: "black" },
  ];

  const RANKS = [
    { label: "2", value: 2 },
    { label: "3", value: 3 },
    { label: "4", value: 4 },
    { label: "5", value: 5 },
    { label: "6", value: 6 },
    { label: "7", value: 7 },
    { label: "8", value: 8 },
    { label: "9", value: 9 },
    { label: "10", value: 10 },
    { label: "J", value: 11 },
    { label: "Q", value: 12 },
    { label: "K", value: 13 },
    { label: "A", value: 14 }, // Aces are high
  ];

  const REVEAL_DELAY_MS = 2800;

  function createFullDeck() {
    const deck = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({
          id: `${rank.label}${suit.symbol}`,
          rank: rank.label,
          value: rank.value,
          suit: suit.symbol,
          suitName: suit.name,
          color: suit.color,
        });
      }
    }
    return deck;
  }

  function shuffle(array) {
    const arr = array.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function generateRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  function getOrCreatePlayerId() {
    let id = sessionStorage.getItem("morgans_run_player_id");
    if (!id) {
      id = "p_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      sessionStorage.setItem("morgans_run_player_id", id);
    }
    return id;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // --- Client & Host State ---
  const myId = getOrCreatePlayerId();
  let myName = "";
  let myJoinedAt = Date.now();
  let roomCode = "";
  let transport = null;

  let peers = []; // sorted array of { id, name, joinedAt }
  let hostId = null;

  // Host-only private state
  let hostDeck = [];
  let hostGuesses = {}; // { [playerId]: 'red'|'black'|'higher'|'lower'|'same' }
  let hostRevealTimer = null;

  // Shared public state (received by all clients, mutated only by host)
  let gameState = createInitialState();

  // Client-local UI tracking
  let myLocalGuess = null;
  let lastRenderedCardId = null;

  function createInitialState() {
    return {
      phase: "lobby", // 'lobby' | 'guess_color' | 'guess_hl' | 'reveal' | 'gameover'
      roundNumber: 0,
      turnNumber: 0,
      currentCard: null,
      previousCard: null,
      cardHistory: [],
      cardsRemaining: 52,
      players: {}, // { [id]: { id, name, alive, streak, spectating, hasGuessed, lastGuess, lastResult } }
      revealInfo: null, // { correctAnswer, nextPhase, survivedCount, eliminatedCount, reason }
      winners: [],
      hostId: null,
    };
  }

  function isHost() {
    return hostId === myId;
  }

  // --- DOM Elements ---
  const el = {
    entryScreen: document.getElementById("entry-screen"),
    gameScreen: document.getElementById("game-screen"),
    nameInput: document.getElementById("player-name"),
    roomInput: document.getElementById("room-code"),
    createBtn: document.getElementById("create-room-btn"),
    joinBtn: document.getElementById("join-room-btn"),
    entryError: document.getElementById("entry-error"),

    roomBadge: document.getElementById("room-code-display"),
    copyLinkBtn: document.getElementById("copy-link-btn"),
    modeBadge: document.getElementById("mode-badge"),
    leaveBtn: document.getElementById("leave-room-btn"),
    deckCount: document.getElementById("deck-count"),
    roundBadge: document.getElementById("round-badge"),

    phaseBanner: document.getElementById("phase-banner"),
    cardStage: document.getElementById("card-stage"),
    controlsArea: document.getElementById("controls-area"),
    hostBar: document.getElementById("host-bar"),
    playersList: document.getElementById("players-list"),
    playerCount: document.getElementById("player-count"),
    historyStrip: document.getElementById("history-strip"),
    gameoverPanel: document.getElementById("gameover-panel"),
    gameoverContent: document.getElementById("gameover-content"),
  };

  // --- Host Game Engine ---
  function broadcastState() {
    if (!isHost() || !transport) return;
    gameState.hostId = myId;
    transport.send("state_sync", gameState);
  }

  function ensureHostDeck() {
    if (hostDeck.length === 0 && gameState.cardsRemaining > 0) {
      // Reconstruct unseen deck (e.g. after host migration)
      const seen = new Set(gameState.cardHistory.map((c) => c.id));
      hostDeck = shuffle(createFullDeck().filter((c) => !seen.has(c.id)));
      gameState.cardsRemaining = hostDeck.length;
    }
  }

  function syncPeersIntoState() {
    if (!isHost()) return;

    const activeIds = new Set(peers.map((p) => p.id));
    const inProgress =
      gameState.phase === "guess_color" ||
      gameState.phase === "guess_hl" ||
      gameState.phase === "reveal";

    // Add newly connected peers
    for (const peer of peers) {
      if (!gameState.players[peer.id]) {
        gameState.players[peer.id] = {
          id: peer.id,
          name: peer.name,
          alive: !inProgress,
          streak: 0,
          spectating: inProgress,
          hasGuessed: false,
          lastGuess: null,
          lastResult: null,
        };
      } else {
        gameState.players[peer.id].name = peer.name;
        gameState.players[peer.id].disconnected = false;
      }
    }

    // Handle disconnected peers
    for (const id of Object.keys(gameState.players)) {
      if (!activeIds.has(id)) {
        if (gameState.phase === "lobby") {
          delete gameState.players[id];
        } else {
          gameState.players[id].disconnected = true;
          gameState.players[id].alive = false;
        }
      }
    }

    // If a disconnect means all remaining alive players have guessed, resolve now
    if (gameState.phase === "guess_color" || gameState.phase === "guess_hl") {
      checkAndResolveTurn();
    }

    broadcastState();
  }

  function startNewRun() {
    if (!isHost()) return;
    clearTimeout(hostRevealTimer);
    hostDeck = shuffle(createFullDeck());
    hostGuesses = {};

    const nextPlayers = {};
    for (const peer of peers) {
      nextPlayers[peer.id] = {
        id: peer.id,
        name: peer.name,
        alive: true,
        streak: 0,
        spectating: false,
        hasGuessed: false,
        lastGuess: null,
        lastResult: null,
      };
    }

    gameState = {
      phase: "guess_color",
      roundNumber: (gameState.roundNumber || 0) + 1,
      turnNumber: 1,
      currentCard: null,
      previousCard: null,
      cardHistory: [],
      cardsRemaining: hostDeck.length,
      players: nextPlayers,
      revealInfo: null,
      winners: [],
      hostId: myId,
    };

    broadcastState();
  }

  function handlePlayerGuess(playerId, guess) {
    if (!isHost()) return;
    const p = gameState.players[playerId];
    if (!p || !p.alive) return;

    if (gameState.phase === "guess_color") {
      if (guess !== "red" && guess !== "black") return;
    } else if (gameState.phase === "guess_hl") {
      if (guess !== "higher" && guess !== "lower" && guess !== "same") return;
    } else {
      return;
    }

    hostGuesses[playerId] = guess;
    p.hasGuessed = true;

    if (!checkAndResolveTurn()) {
      broadcastState();
    }
  }

  function checkAndResolveTurn(force = false) {
    if (!isHost()) return false;
    if (gameState.phase !== "guess_color" && gameState.phase !== "guess_hl") return false;

    const alivePlayers = Object.values(gameState.players).filter((p) => p.alive);
    if (alivePlayers.length === 0) {
      finishGame("All players left the run.");
      return true;
    }

    const allGuessed = alivePlayers.every((p) => Boolean(hostGuesses[p.id]));
    if (!allGuessed && !force) return false;

    ensureHostDeck();
    const drawnCard = hostDeck.pop();
    if (!drawnCard) {
      finishGame("The 52-card deck ran out!");
      return true;
    }

    const prevCard = gameState.currentCard;
    let correctAnswer = "";

    if (gameState.phase === "guess_color") {
      correctAnswer = drawnCard.color; // 'red' | 'black'
    } else {
      if (drawnCard.value > prevCard.value) correctAnswer = "higher";
      else if (drawnCard.value < prevCard.value) correctAnswer = "lower";
      else correctAnswer = "same";
    }

    let survivedCount = 0;
    let eliminatedCount = 0;

    for (const p of Object.values(gameState.players)) {
      if (!p.alive) {
        p.lastGuess = null;
        p.lastResult = null;
        p.hasGuessed = false;
        continue;
      }

      const guess = hostGuesses[p.id] || null;
      p.lastGuess = guess;
      p.hasGuessed = false;

      if (guess === correctAnswer) {
        p.streak += 1;
        p.lastResult = "survived";
        survivedCount += 1;
      } else {
        p.alive = false;
        p.lastResult = "eliminated";
        eliminatedCount += 1;
      }
    }

    hostGuesses = {};
    gameState.previousCard = prevCard;
    gameState.currentCard = drawnCard;
    gameState.cardHistory.push(drawnCard);
    gameState.cardsRemaining = hostDeck.length;

    let nextPhase = "guess_hl";
    let reason = null;
    if (survivedCount === 0) {
      nextPhase = "gameover";
      reason = "All players have been eliminated!";
    } else if (hostDeck.length === 0) {
      nextPhase = "gameover";
      reason = "Deck exhausted — survivors beat all 52 cards!";
    }

    gameState.phase = "reveal";
    gameState.revealInfo = {
      correctAnswer,
      nextPhase,
      survivedCount,
      eliminatedCount,
      reason,
    };

    broadcastState();

    clearTimeout(hostRevealTimer);
    hostRevealTimer = setTimeout(() => {
      advanceFromReveal();
    }, REVEAL_DELAY_MS);

    return true;
  }

  function advanceFromReveal() {
    if (!isHost() || gameState.phase !== "reveal") return;
    clearTimeout(hostRevealTimer);

    const info = gameState.revealInfo;
    if (!info || info.nextPhase === "gameover") {
      finishGame(info ? info.reason : "Run complete.");
      return;
    }

    for (const p of Object.values(gameState.players)) {
      p.hasGuessed = false;
      p.lastGuess = null;
      p.lastResult = null;
    }
    hostGuesses = {};
    gameState.turnNumber += 1;
    gameState.phase = "guess_hl";
    gameState.revealInfo = null;
    broadcastState();
  }

  function finishGame(reason) {
    if (!isHost()) return;
    clearTimeout(hostRevealTimer);

    const participants = Object.values(gameState.players).filter((p) => !p.spectating);
    const maxStreak = participants.reduce((m, p) => Math.max(m, p.streak), 0);
    const winners =
      maxStreak > 0
        ? participants.filter((p) => p.streak === maxStreak).map((p) => p.name)
        : [];

    gameState.phase = "gameover";
    gameState.winners = winners;
    gameState.revealInfo = { ...(gameState.revealInfo || {}), reason };
    broadcastState();
  }

  // --- Network Callbacks ---
  function onBroadcast(event, data) {
    if (event === "state_sync" && data) {
      const prevPhase = gameState.phase;
      const prevTurn = gameState.turnNumber;
      gameState = data;
      if (gameState.phase !== prevPhase || gameState.turnNumber !== prevTurn) {
        myLocalGuess = null;
      }
      render();
      return;
    }

    if (event === "guess" && data && isHost()) {
      handlePlayerGuess(data.playerId, data.guess);
    }
  }

  function onPresence(sortedPeers) {
    const previousHost = hostId;
    peers = sortedPeers;
    hostId = peers.length > 0 ? peers[0].id : null;

    if (isHost()) {
      // If we just became host mid-game, make sure deck is ready
      if (previousHost !== myId && gameState.phase !== "lobby") {
        ensureHostDeck();
      }
      syncPeersIntoState();
    } else {
      render();
    }
  }

  function onStatus(state, label) {
    el.modeBadge.textContent = label;
    el.modeBadge.className = `pill status-${state}`;
  }

  // --- Client Actions ---
  function submitGuess(guess) {
    if (!transport) return;
    const me = gameState.players[myId];
    if (!me || !me.alive) return;
    myLocalGuess = guess;
    transport.send("guess", { playerId: myId, guess });
    render();
  }

  function enterRoom(code, name) {
    roomCode = code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    myName = name.trim().slice(0, 20);
    myJoinedAt = Date.now();

    if (!myName) {
      el.entryError.textContent = "Please enter your name.";
      return;
    }
    if (!roomCode) {
      el.entryError.textContent = "Please enter a room code.";
      return;
    }

    el.entryError.textContent = "";
    localStorage.setItem("morgans_run_name", myName);

    // Put room code in URL for easy sharing
    const url = new URL(window.location.href);
    url.searchParams.set("room", roomCode);
    window.history.replaceState({}, "", url.toString());

    el.roomBadge.textContent = roomCode;
    el.entryScreen.classList.add("hidden");
    el.gameScreen.classList.remove("hidden");

    gameState = createInitialState();
    myLocalGuess = null;
    lastRenderedCardId = null;

    transport = window.createRoomTransport({
      roomCode,
      player: { id: myId, name: myName, joinedAt: myJoinedAt },
      onBroadcast,
      onPresence,
      onStatus,
    });

    render();
  }

  async function leaveRoom() {
    clearTimeout(hostRevealTimer);
    if (transport) {
      await transport.disconnect();
      transport = null;
    }
    peers = [];
    hostId = null;
    gameState = createInitialState();
    el.gameScreen.classList.add("hidden");
    el.entryScreen.classList.remove("hidden");
  }

  // --- Rendering ---
  function renderCardFace(card, extraClass = "") {
    if (!card) {
      return `
        <div class="playing-card card-back ${extraClass}">
          <div class="card-back-pattern">
            <span>MR</span>
          </div>
        </div>
      `;
    }
    const colorClass = card.color === "red" ? "card-red" : "card-black";
    return `
      <div class="playing-card ${colorClass} ${extraClass}">
        <div class="card-corner top-left">
          <span class="card-rank">${card.rank}</span>
          <span class="card-suit">${card.suit}</span>
        </div>
        <div class="card-center">${card.suit}</div>
        <div class="card-corner bottom-right">
          <span class="card-rank">${card.rank}</span>
          <span class="card-suit">${card.suit}</span>
        </div>
      </div>
    `;
  }

  function formatGuessLabel(guess) {
    if (!guess) return "No guess";
    const map = {
      red: "Red ♥♦",
      black: "Black ♠♣",
      higher: "Higher ▲",
      lower: "Lower ▼",
      same: "Same =",
    };
    return map[guess] || guess;
  }

  function render() {
    const me = gameState.players[myId];
    const playersArr = Object.values(gameState.players);
    const alivePlayers = playersArr.filter((p) => p.alive);

    el.deckCount.textContent = `${gameState.cardsRemaining} / 52 left`;
    el.roundBadge.textContent =
      gameState.roundNumber > 0 ? `Run #${gameState.roundNumber}` : "Lobby";

    // --- Phase Banner & Card Stage ---
    let bannerHtml = "";
    let stageHtml = "";
    let controlsHtml = "";
    let hostHtml = "";

    const isNewCard =
      gameState.currentCard && gameState.currentCard.id !== lastRenderedCardId;
    if (gameState.currentCard) {
      lastRenderedCardId = gameState.currentCard.id;
    } else {
      lastRenderedCardId = null;
    }
    const flipClass = isNewCard ? "card-deal" : "";

    if (gameState.phase === "lobby") {
      bannerHtml = `<h2>Waiting in Lobby</h2><p>Share room code <strong>${escapeHtml(
        roomCode
      )}</strong> with your friends. Up to a dozen players can join!</p>`;
      stageHtml = `
        <div class="card-slot">
          ${renderCardFace(null)}
          <div class="slot-label">52-Card Deck Ready</div>
        </div>
      `;
      if (isHost()) {
        controlsHtml = `<button class="btn btn-gold btn-lg" id="start-run-btn">Start Morgan's Run</button>`;
      } else {
        controlsHtml = `<p class="muted-note">Waiting for the host to deal the first card…</p>`;
      }
    } else if (gameState.phase === "guess_color") {
      const guessedCount = alivePlayers.filter((p) => p.hasGuessed).length;
      bannerHtml = `
        <h2>Card #1 — Red or Black?</h2>
        <p>Guess the color of the first card drawn. (${guessedCount}/${alivePlayers.length} locked in)</p>
      `;
      stageHtml = `
        <div class="card-slot">
          ${renderCardFace(null, "pulse-subtle")}
          <div class="slot-label">First Card</div>
        </div>
      `;

      if (me && me.alive) {
        const picked = myLocalGuess;
        controlsHtml = `
          <div class="guess-buttons">
            <button class="btn btn-red ${picked === "red" ? "selected" : ""}" data-guess="red" ${
          me.hasGuessed ? "disabled" : ""
        }>Red ♥ ♦</button>
            <button class="btn btn-black ${picked === "black" ? "selected" : ""}" data-guess="black" ${
          me.hasGuessed ? "disabled" : ""
        }>Black ♠ ♣</button>
          </div>
          ${
            me.hasGuessed
              ? `<p class="locked-note">Locked in: <strong>${formatGuessLabel(
                  picked
                )}</strong> — waiting for others…</p>`
              : ""
          }
        `;
      } else {
        controlsHtml = `<p class="spectator-note">You are spectating this run. You'll be dealt into the next run!</p>`;
      }

      if (isHost()) {
        hostHtml = `<button class="btn btn-ghost btn-sm" id="force-reveal-btn">Force Reveal Now</button>`;
      }
    } else if (gameState.phase === "guess_hl") {
      const guessedCount = alivePlayers.filter((p) => p.hasGuessed).length;
      const cur = gameState.currentCard;
      bannerHtml = `
        <h2>Card #${gameState.turnNumber} — Higher, Lower, or Same?</h2>
        <p>Compare the next card to <strong>${cur.rank}${cur.suit}</strong> (Aces are high). (${guessedCount}/${alivePlayers.length} locked in)</p>
      `;
      stageHtml = `
        <div class="card-slot">
          ${renderCardFace(cur)}
          <div class="slot-label">Current Card</div>
        </div>
        <div class="vs-arrow">→</div>
        <div class="card-slot">
          ${renderCardFace(null, "pulse-subtle")}
          <div class="slot-label">Next Card</div>
        </div>
      `;

      if (me && me.alive) {
        const picked = myLocalGuess;
        controlsHtml = `
          <div class="guess-buttons three-col">
            <button class="btn btn-higher ${picked === "higher" ? "selected" : ""}" data-guess="higher" ${
          me.hasGuessed ? "disabled" : ""
        }>Higher ▲</button>
            <button class="btn btn-same ${picked === "same" ? "selected" : ""}" data-guess="same" ${
          me.hasGuessed ? "disabled" : ""
        }>Same =</button>
            <button class="btn btn-lower ${picked === "lower" ? "selected" : ""}" data-guess="lower" ${
          me.hasGuessed ? "disabled" : ""
        }>Lower ▼</button>
          </div>
          ${
            me.hasGuessed
              ? `<p class="locked-note">Locked in: <strong>${formatGuessLabel(
                  picked
                )}</strong> — waiting for others…</p>`
              : ""
          }
        `;
      } else {
        controlsHtml = `<p class="spectator-note">${
          me && me.spectating
            ? "You joined mid-run — you'll play next round!"
            : "You've been eliminated! Watching the remaining runners…"
        }</p>`;
      }

      if (isHost()) {
        hostHtml = `<button class="btn btn-ghost btn-sm" id="force-reveal-btn">Force Reveal Now</button>`;
      }
    } else if (gameState.phase === "reveal") {
      const info = gameState.revealInfo || {};
      const cur = gameState.currentCard;
      const prev = gameState.previousCard;
      const answerText = formatGuessLabel(info.correctAnswer);

      bannerHtml = `
        <h2>${cur.rank}${cur.suit} — ${answerText}!</h2>
        <p>${info.survivedCount} survived · ${info.eliminatedCount} eliminated</p>
      `;

      stageHtml = prev
        ? `
          <div class="card-slot dim">
            ${renderCardFace(prev)}
            <div class="slot-label">Previous</div>
          </div>
          <div class="vs-arrow">→</div>
          <div class="card-slot">
            ${renderCardFace(cur, flipClass)}
            <div class="slot-label">Drawn</div>
          </div>
        `
        : `
          <div class="card-slot">
            ${renderCardFace(cur, flipClass)}
            <div class="slot-label">Drawn</div>
          </div>
        `;

      controlsHtml = `<p class="muted-note">${
        info.nextPhase === "gameover" ? "Wrapping up the run…" : "Next guess coming up…"
      }</p>`;

      if (isHost()) {
        hostHtml = `<button class="btn btn-ghost btn-sm" id="skip-reveal-btn">Continue Now →</button>`;
      }
    } else if (gameState.phase === "gameover") {
      const cur = gameState.currentCard;
      bannerHtml = `
        <h2>Run Over!</h2>
        <p>${escapeHtml((gameState.revealInfo && gameState.revealInfo.reason) || "All players eliminated.")}</p>
      `;
      stageHtml = cur
        ? `
          <div class="card-slot">
            ${renderCardFace(cur)}
            <div class="slot-label">Final Card</div>
          </div>
        `
        : "";
      controlsHtml = isHost()
        ? `<button class="btn btn-gold btn-lg" id="play-again-btn">Play Again (Reshuffle 52 Cards)</button>`
        : `<p class="muted-note">Waiting for the host to start a new run…</p>`;
    }

    el.phaseBanner.innerHTML = bannerHtml;
    el.cardStage.innerHTML = stageHtml;
    el.controlsArea.innerHTML = controlsHtml;
    el.hostBar.innerHTML = hostHtml;

    // Bind dynamic buttons
    const startBtn = document.getElementById("start-run-btn");
    if (startBtn) startBtn.addEventListener("click", startNewRun);

    const playAgainBtn = document.getElementById("play-again-btn");
    if (playAgainBtn) playAgainBtn.addEventListener("click", startNewRun);

    const forceBtn = document.getElementById("force-reveal-btn");
    if (forceBtn) forceBtn.addEventListener("click", () => checkAndResolveTurn(true));

    const skipBtn = document.getElementById("skip-reveal-btn");
    if (skipBtn) skipBtn.addEventListener("click", advanceFromReveal);

    el.controlsArea.querySelectorAll("[data-guess]").forEach((btn) => {
      btn.addEventListener("click", () => submitGuess(btn.dataset.guess));
    });

    // --- Game Over Standings ---
    if (gameState.phase === "gameover") {
      el.gameoverPanel.classList.remove("hidden");
      const sorted = playersArr
        .filter((p) => !p.spectating)
        .sort((a, b) => b.streak - a.streak || a.name.localeCompare(b.name));

      const winnersText =
        gameState.winners && gameState.winners.length > 0
          ? `🏆 ${gameState.winners.map(escapeHtml).join(" & ")} led the run!`
          : "Nobody survived the first card!";

      const rows = sorted
        .map((p, idx) => {
          const isWinner =
            gameState.winners && gameState.winners.includes(p.name) && p.streak > 0;
          return `
            <div class="standing-row ${isWinner ? "winner-row" : ""}">
              <span class="standing-rank">#${idx + 1}</span>
              <span class="standing-name">${escapeHtml(p.name)}${
            p.id === myId ? " (you)" : ""
          }</span>
              <span class="standing-streak">${p.streak} ${
            p.streak === 1 ? "card" : "cards"
          }</span>
            </div>
          `;
        })
        .join("");

      el.gameoverContent.innerHTML = `
        <div class="winner-banner">${winnersText}</div>
        <div class="standings-list">${rows || "<p class='muted-note'>No players in this run.</p>"}</div>
      `;
    } else {
      el.gameoverPanel.classList.add("hidden");
    }

    // --- Players Roster ---
    const sortedPlayers = playersArr.slice().sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      if (b.streak !== a.streak) return b.streak - a.streak;
      return a.name.localeCompare(b.name);
    });

    el.playerCount.textContent = `${alivePlayers.length}/${playersArr.length} in`;
    el.playersList.innerHTML = sortedPlayers
      .map((p) => {
        const isMe = p.id === myId;
        const isP_Host = p.id === hostId;
        let statusTag = "";
        let rowClass = "player-row";

        if (gameState.phase === "lobby") {
          statusTag = `<span class="tag tag-ready">Ready</span>`;
        } else if (p.spectating) {
          rowClass += " is-out";
          statusTag = `<span class="tag tag-out">Spectating</span>`;
        } else if (gameState.phase === "reveal" && p.lastResult) {
          if (p.lastResult === "survived") {
            statusTag = `<span class="tag tag-ok">${formatGuessLabel(p.lastGuess)} ✓</span>`;
          } else {
            rowClass += " is-out";
            statusTag = `<span class="tag tag-bad">${formatGuessLabel(p.lastGuess)} ✕</span>`;
          }
        } else if (p.alive) {
          statusTag = p.hasGuessed
            ? `<span class="tag tag-locked">Locked in ✓</span>`
            : `<span class="tag tag-thinking">Choosing…</span>`;
        } else {
          rowClass += " is-out";
          statusTag = `<span class="tag tag-out">Out (${p.streak})</span>`;
        }

        return `
          <div class="${rowClass}">
            <div class="player-info">
              <span class="player-name">${escapeHtml(p.name)}${isMe ? " <em>(you)</em>" : ""}</span>
              ${isP_Host ? `<span class="host-chip">HOST</span>` : ""}
            </div>
            <div class="player-meta">
              ${
                gameState.phase !== "lobby" && p.alive
                  ? `<span class="streak-chip" title="Cards survived">🔥 ${p.streak}</span>`
                  : ""
              }
              ${statusTag}
            </div>
          </div>
        `;
      })
      .join("");

    // --- Card History Strip ---
    if (gameState.cardHistory.length === 0) {
      el.historyStrip.innerHTML = `<span class="muted-note">No cards drawn yet.</span>`;
    } else {
      el.historyStrip.innerHTML = gameState.cardHistory
        .map(
          (c) =>
            `<span class="mini-card ${c.color === "red" ? "card-red" : "card-black"}">${
              c.rank
            }${c.suit}</span>`
        )
        .join("");
    }
  }

  // --- Entry Screen & Topbar Events ---
  function init() {
    const savedName = localStorage.getItem("morgans_run_name");
    if (savedName) el.nameInput.value = savedName;

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get("room");
    if (urlRoom) {
      el.roomInput.value = urlRoom.toUpperCase();
    }

    el.createBtn.addEventListener("click", () => {
      const code = generateRoomCode();
      enterRoom(code, el.nameInput.value);
    });

    el.joinBtn.addEventListener("click", () => {
      enterRoom(el.roomInput.value, el.nameInput.value);
    });

    el.roomInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") enterRoom(el.roomInput.value, el.nameInput.value);
    });

    el.nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        if (el.roomInput.value.trim()) {
          enterRoom(el.roomInput.value, el.nameInput.value);
        } else {
          enterRoom(generateRoomCode(), el.nameInput.value);
        }
      }
    });

    el.copyLinkBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(window.location.href);
        const orig = el.copyLinkBtn.textContent;
        el.copyLinkBtn.textContent = "Copied!";
        setTimeout(() => (el.copyLinkBtn.textContent = orig), 1500);
      } catch (_) {
        prompt("Copy this invite link:", window.location.href);
      }
    });

    el.leaveBtn.addEventListener("click", leaveRoom);
  }

  init();
})();
