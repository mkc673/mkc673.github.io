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
  const SAME_REVEAL_DELAY_MS = 4800;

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
  const AV = window.MORGANS_AVATAR;
  const myId = getOrCreatePlayerId();
  let myName = "";
  let myAvatar = AV.loadOrCreateAvatar();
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
  let lastCelebratedEventId = null;
  let sameBannerTimer = null;

  function nameKey(name) {
    return String(name || "").trim().toLowerCase();
  }

  function createInitialState() {
    return {
      phase: "lobby", // 'lobby' | 'guess_color' | 'guess_hl' | 'reveal' | 'gameover'
      roundNumber: 0,
      turnNumber: 0,
      currentCard: null,
      previousCard: null,
      cardHistory: [],
      cardsRemaining: 52,
      players: {}, // { [id]: { id, name, alive, streak, bestStreak, beatBestThisRun, spectating, hasGuessed, lastGuess, lastResult } }
      bestStreaks: {}, // { [nameKey]: number } persisted across runs in room
      sameHallOfFame: [], // [{ id, name, card, previousCard, roundNumber }]
      revealInfo: null, // { correctAnswer, nextPhase, survivedCount, eliminatedCount, reason, sameInductees, sameEventId }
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
    entryAvatarPreview: document.getElementById("entry-avatar-preview"),
    entryCustomizeBtn: document.getElementById("entry-customize-avatar-btn"),
    entryRandomBtn: document.getElementById("entry-random-avatar-btn"),

    roomBadge: document.getElementById("room-code-display"),
    copyLinkBtn: document.getElementById("copy-link-btn"),
    gameCustomizeBtn: document.getElementById("game-customize-avatar-btn"),
    modeBadge: document.getElementById("mode-badge"),
    leaveBtn: document.getElementById("leave-room-btn"),
    roundBadge: document.getElementById("round-badge"),

    tableSeats: document.getElementById("table-seats"),
    phaseBanner: document.getElementById("phase-banner"),
    cardStage: document.getElementById("card-stage"),
    controlsArea: document.getElementById("controls-area"),
    hostBar: document.getElementById("host-bar"),
    playersList: document.getElementById("players-list"),
    playerCount: document.getElementById("player-count"),
    hofBox: document.getElementById("hof-box"),
    hofList: document.getElementById("hof-list"),
    historyStrip: document.getElementById("history-strip"),
    gameoverPanel: document.getElementById("gameover-panel"),
    gameoverContent: document.getElementById("gameover-content"),
    celebrationCanvas: document.getElementById("celebration-canvas"),
    sameAnnouncement: document.getElementById("same-announcement"),

    avatarModal: document.getElementById("avatar-modal"),
    modalAvatarPreview: document.getElementById("modal-avatar-preview"),
    modalRandomBtn: document.getElementById("modal-random-avatar-btn"),
    avatarControls: document.getElementById("avatar-controls"),
    avatarModalClose: document.getElementById("avatar-modal-close"),
    avatarModalDone: document.getElementById("avatar-modal-done"),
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
    if (!gameState.bestStreaks) gameState.bestStreaks = {};
    if (!gameState.sameHallOfFame) gameState.sameHallOfFame = [];

    for (const peer of peers) {
      const key = nameKey(peer.name);
      const knownBest = gameState.bestStreaks[key] || 0;
      if (!gameState.players[peer.id]) {
        gameState.players[peer.id] = {
          id: peer.id,
          name: peer.name,
          avatar: AV.normalizeAvatar(peer.avatar),
          joinedAt: peer.joinedAt || Date.now(),
          alive: !inProgress,
          streak: 0,
          bestStreak: knownBest,
          beatBestThisRun: false,
          spectating: inProgress,
          hasGuessed: false,
          currentGuess: null,
          lastGuess: null,
          lastResult: null,
        };
      } else {
        gameState.players[peer.id].name = peer.name;
        if (!gameState.players[peer.id].avatar && peer.avatar) {
          gameState.players[peer.id].avatar = AV.normalizeAvatar(peer.avatar);
        }
        gameState.players[peer.id].bestStreak = Math.max(
          gameState.players[peer.id].bestStreak || 0,
          knownBest
        );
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

    // End the run if every active player disconnected mid-run
    if (gameState.phase === "guess_color" || gameState.phase === "guess_hl") {
      const stillAlive = Object.values(gameState.players).filter((p) => p.alive);
      if (stillAlive.length === 0) {
        finishGame("All players left the run.");
        return;
      }
    }

    broadcastState();
  }

  function startNewRun() {
    if (!isHost()) return;
    clearTimeout(hostRevealTimer);
    hostDeck = shuffle(createFullDeck());
    hostGuesses = {};

    const preservedBest = { ...(gameState.bestStreaks || {}) };
    const preservedHof = Array.isArray(gameState.sameHallOfFame)
      ? gameState.sameHallOfFame.slice()
      : [];

    const nextPlayers = {};
    for (const peer of peers) {
      const key = nameKey(peer.name);
      const knownBest = preservedBest[key] || 0;
      const existing = gameState.players && gameState.players[peer.id];
      nextPlayers[peer.id] = {
        id: peer.id,
        name: peer.name,
        avatar: (existing && existing.avatar) || AV.normalizeAvatar(peer.avatar),
        joinedAt: (existing && existing.joinedAt) || peer.joinedAt || Date.now(),
        alive: true,
        streak: 0,
        bestStreak: knownBest,
        beatBestThisRun: false,
        spectating: false,
        hasGuessed: false,
        currentGuess: null,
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
      bestStreaks: preservedBest,
      sameHallOfFame: preservedHof,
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
    p.currentGuess = guess;
    broadcastState();
  }

  function revealNextCard() {
    if (!isHost()) return false;
    if (gameState.phase !== "guess_color" && gameState.phase !== "guess_hl") return false;

    const alivePlayers = Object.values(gameState.players).filter((p) => p.alive);
    if (alivePlayers.length === 0) {
      finishGame("All players left the run.");
      return true;
    }

    ensureHostDeck();
    const prevCard = gameState.currentCard;

    // Easter egg: if an alive player named "same" (case-insensitive) guesses "same",
    // force a matching-rank card to be drawn.
    const sameCheatActive =
      gameState.phase === "guess_hl" &&
      prevCard &&
      alivePlayers.some(
        (p) => nameKey(p.name) === "same" && (hostGuesses[p.id] || p.currentGuess) === "same"
      );

    let drawnCard = null;
    if (sameCheatActive) {
      const matchIdx = hostDeck.findIndex((c) => c.value === prevCard.value);
      if (matchIdx !== -1) {
        drawnCard = hostDeck.splice(matchIdx, 1)[0];
      } else if (hostDeck.length > 0) {
        hostDeck.pop();
        const altSuit = SUITS.find((s) => s.symbol !== prevCard.suit) || SUITS[0];
        drawnCard = {
          id: `${prevCard.rank}${altSuit.symbol}_${gameState.turnNumber}`,
          rank: prevCard.rank,
          value: prevCard.value,
          suit: altSuit.symbol,
          suitName: altSuit.name,
          color: altSuit.color,
        };
      }
    } else {
      drawnCard = hostDeck.pop();
    }

    if (!drawnCard) {
      finishGame("The 52-card deck ran out!");
      return true;
    }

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
    const sameInductees = [];

    if (!gameState.bestStreaks) gameState.bestStreaks = {};
    if (!gameState.sameHallOfFame) gameState.sameHallOfFame = [];

    for (const p of Object.values(gameState.players)) {
      if (!p.alive) {
        p.lastGuess = null;
        p.lastResult = null;
        p.hasGuessed = false;
        p.currentGuess = null;
        continue;
      }

      const guess = hostGuesses[p.id] || p.currentGuess || null;
      p.lastGuess = guess;
      p.hasGuessed = false;
      p.currentGuess = null;

      if (guess === correctAnswer) {
        p.streak += 1;
        p.lastResult = "survived";
        survivedCount += 1;

        const key = nameKey(p.name);
        const prevBest = gameState.bestStreaks[key] || 0;
        if (p.streak > prevBest) {
          gameState.bestStreaks[key] = p.streak;
          p.bestStreak = p.streak;
          p.beatBestThisRun = true;
        } else {
          p.bestStreak = prevBest;
        }

        if (correctAnswer === "same") {
          sameInductees.push(p.name);
          gameState.sameHallOfFame.unshift({
            id: `${gameState.roundNumber}_${gameState.turnNumber}_${p.id}`,
            name: p.name,
            card: drawnCard,
            previousCard: prevCard,
            roundNumber: gameState.roundNumber,
          });
        }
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

    const sameEventId =
      sameInductees.length > 0
        ? `same_${gameState.roundNumber}_${gameState.turnNumber}_${drawnCard.id}`
        : null;

    gameState.phase = "reveal";
    gameState.revealInfo = {
      correctAnswer,
      nextPhase,
      survivedCount,
      eliminatedCount,
      reason,
      sameInductees,
      sameEventId,
    };

    broadcastState();

    clearTimeout(hostRevealTimer);
    const delay = sameInductees.length > 0 ? SAME_REVEAL_DELAY_MS : REVEAL_DELAY_MS;
    hostRevealTimer = setTimeout(() => {
      advanceFromReveal();
    }, delay);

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
      p.currentGuess = null;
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
      return;
    }

    if (event === "update_avatar" && data && isHost()) {
      const p = gameState.players[data.playerId];
      if (p) {
        p.avatar = AV.normalizeAvatar(data.avatar);
        broadcastState();
      }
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
      player: { id: myId, name: myName, joinedAt: myJoinedAt, avatar: myAvatar },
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
  function renderCardFace(card, extraClass = "", attrs = "") {
    if (!card) {
      return `
        <div class="playing-card card-back ${extraClass}" ${attrs}>
          <div class="card-back-pattern">
            <span>MR</span>
          </div>
        </div>
      `;
    }
    const colorClass = card.color === "red" ? "card-red" : "card-black";
    return `
      <div class="playing-card ${colorClass} ${extraClass}" ${attrs}>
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

  function renderFlippingCard(card, extraClass = "") {
    const colorClass = card.color === "red" ? "card-red" : "card-black";
    return `
      <div class="flip-card-flyer">
        <div class="flip-card-inner">
          <div class="flip-face flip-face-front playing-card ${colorClass} ${extraClass}">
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
          <div class="flip-face flip-face-back playing-card card-back">
            <div class="card-back-pattern">
              <span>MR</span>
            </div>
          </div>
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
          <div class="slot-label">Deck Ready</div>
        </div>
      `;
      if (isHost()) {
        controlsHtml = `<button class="btn btn-gold btn-lg" id="start-run-btn">Start Morgan's Run</button>`;
      } else {
        controlsHtml = `<p class="muted-note">Waiting for the dealer to start the run…</p>`;
      }
    } else if (gameState.phase === "guess_color") {
      const guessedCount = alivePlayers.filter((p) => p.hasGuessed).length;
      const allIn = alivePlayers.length > 0 && guessedCount === alivePlayers.length;
      const cardClasses = isHost()
        ? `pulse-subtle clickable-card deck-stack ${allIn ? "ready-to-flip" : ""}`
        : "pulse-subtle deck-stack";
      const cardAttrs = isHost()
        ? `id="flip-card-btn" role="button" tabindex="0" title="Click to flip card"`
        : "";
      bannerHtml = `
        <h2>Red or Black?</h2>
        <p>Guess the color of the first card. (${guessedCount}/${alivePlayers.length} guessed)</p>
      `;
      stageHtml = `
        <div class="card-slot">
          <div class="pile-stack">
            <div class="card-placeholder"></div>
          </div>
          <div class="slot-label">Face-Up Pile</div>
        </div>
        <div class="vs-arrow">←</div>
        <div class="card-slot">
          ${renderCardFace(null, cardClasses, cardAttrs)}
          <div class="slot-label ${isHost() ? "dealer-prompt" : ""}">${
        isHost() ? "Click Card to Flip" : "Deck"
      }</div>
        </div>
      `;

      if (me && me.alive) {
        const picked = me.currentGuess || myLocalGuess;
        controlsHtml = `
          <div class="guess-buttons">
            <button class="btn btn-red ${picked === "red" ? "selected" : ""}" data-guess="red">Red ♥ ♦</button>
            <button class="btn btn-black ${picked === "black" ? "selected" : ""}" data-guess="black">Black ♠ ♣</button>
          </div>
          ${
            picked
              ? `<p class="locked-note">Your guess: <strong>${formatGuessLabel(
                  picked
                )}</strong> — ${
                  isHost() ? "click the card to flip!" : "waiting for the dealer to flip…"
                }</p>`
              : ""
          }
        `;
      } else {
        controlsHtml = `<p class="spectator-note">You are spectating this run. You'll be dealt into the next run!</p>`;
      }
    } else if (gameState.phase === "guess_hl") {
      const guessedCount = alivePlayers.filter((p) => p.hasGuessed).length;
      const allIn = alivePlayers.length > 0 && guessedCount === alivePlayers.length;
      const cur = gameState.currentCard;
      const hasStack = gameState.cardHistory.length > 1;
      const cardClasses = isHost()
        ? `pulse-subtle clickable-card deck-stack ${allIn ? "ready-to-flip" : ""}`
        : "pulse-subtle deck-stack";
      const cardAttrs = isHost()
        ? `id="flip-card-btn" role="button" tabindex="0" title="Click to flip next card"`
        : "";
      bannerHtml = `
        <h2>Higher, Lower, or Same?</h2>
        <p>Compare the next card to <strong>${cur.rank}${cur.suit}</strong> (Aces are high). (${guessedCount}/${alivePlayers.length} guessed)</p>
      `;
      stageHtml = `
        <div class="card-slot">
          <div class="pile-stack ${hasStack ? "has-pile-depth" : ""}">
            ${renderCardFace(cur)}
          </div>
          <div class="slot-label">Face-Up Pile</div>
        </div>
        <div class="vs-arrow">←</div>
        <div class="card-slot">
          ${renderCardFace(null, cardClasses, cardAttrs)}
          <div class="slot-label ${isHost() ? "dealer-prompt" : ""}">${
        isHost() ? "Click Card to Flip" : "Next Card"
      }</div>
        </div>
      `;

      if (me && me.alive) {
        const picked = me.currentGuess || myLocalGuess;
        controlsHtml = `
          <div class="guess-buttons three-col">
            <button class="btn btn-higher ${picked === "higher" ? "selected" : ""}" data-guess="higher">Higher ▲</button>
            <button class="btn btn-same ${picked === "same" ? "selected" : ""}" data-guess="same">Same =</button>
            <button class="btn btn-lower ${picked === "lower" ? "selected" : ""}" data-guess="lower">Lower ▼</button>
          </div>
          ${
            picked
              ? `<p class="locked-note">Your guess: <strong>${formatGuessLabel(
                  picked
                )}</strong> — ${
                  isHost() ? "click the card to flip!" : "waiting for the dealer to flip…"
                }</p>`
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
    } else if (gameState.phase === "reveal") {
      const info = gameState.revealInfo || {};
      const cur = gameState.currentCard;
      const prev = gameState.previousCard;
      const answerText = formatGuessLabel(info.correctAnswer);
      const isSameJackpot = Array.isArray(info.sameInductees) && info.sameInductees.length > 0;
      const jackpotClass = isSameJackpot ? "same-jackpot" : "";
      const hasStack = gameState.cardHistory.length > 1;

      bannerHtml = `
        <h2>${cur.rank}${cur.suit} — ${answerText}!</h2>
        <p>${info.survivedCount} survived · ${info.eliminatedCount} eliminated</p>
      `;

      const underCardHtml = prev
        ? `<div class="pile-under">${renderCardFace(prev)}</div>`
        : `<div class="card-placeholder"></div>`;

      const topCardHtml = isNewCard
        ? renderFlippingCard(cur, jackpotClass)
        : renderCardFace(cur, jackpotClass);

      const deckHtml =
        gameState.cardsRemaining > 0
          ? renderCardFace(null, "deck-stack")
          : `<div class="card-placeholder"></div>`;

      stageHtml = `
        <div class="card-slot">
          <div class="pile-stack ${hasStack ? "has-pile-depth" : ""}">
            ${underCardHtml}
            <div class="pile-top">${topCardHtml}</div>
          </div>
          <div class="slot-label">Face-Up Pile</div>
        </div>
        <div class="vs-arrow">${isSameJackpot ? "=" : "←"}</div>
        <div class="card-slot">
          ${deckHtml}
          <div class="slot-label">Deck</div>
        </div>
      `;

      controlsHtml = `<p class="muted-note">${
        info.nextPhase === "gameover" ? "Wrapping up the run…" : "Next guess coming up…"
      }</p>`;

      if (isHost()) {
        hostHtml = `<button class="btn btn-ghost btn-sm" id="skip-reveal-btn">Continue Now →</button>`;
      }

      if (isSameJackpot && info.sameEventId && info.sameEventId !== lastCelebratedEventId) {
        lastCelebratedEventId = info.sameEventId;
        showSameCelebration(info.sameInductees, prev, cur);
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
        ? `<button class="btn btn-gold btn-lg" id="play-again-btn">Play Again (Reshuffle Deck)</button>`
        : `<p class="muted-note">Waiting for the dealer to start a new run…</p>`;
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

    const flipBtn = document.getElementById("flip-card-btn");
    if (flipBtn) {
      flipBtn.addEventListener("click", revealNextCard);
      flipBtn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          revealNextCard();
        }
      });
    }

    const skipBtn = document.getElementById("skip-reveal-btn");
    if (skipBtn) skipBtn.addEventListener("click", advanceFromReveal);

    el.controlsArea.querySelectorAll("[data-guess]").forEach((btn) => {
      btn.addEventListener("click", () => submitGuess(btn.dataset.guess));
    });

    if (gameState.phase !== "reveal") {
      hideSameCelebration();
    }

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
          const best = Math.max(
            p.bestStreak || 0,
            (gameState.bestStreaks && gameState.bestStreaks[nameKey(p.name)]) || 0
          );
          return `
            <div class="standing-row ${isWinner ? "winner-row" : ""}">
              <span class="standing-rank">#${idx + 1}</span>
              <span class="standing-name">
                ${escapeHtml(p.name)}${p.id === myId ? " (you)" : ""}
                ${p.beatBestThisRun && p.streak > 0 ? `<span class="new-best-badge">NEW BEST</span>` : ""}
              </span>
              <span class="standing-streak">${p.streak} ${
            p.streak === 1 ? "card" : "cards"
          }</span>
              <span class="standing-best" title="Longest streak">Best ${best}</span>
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

    // Helper for player status badge shared between sidebar and oval table seats
    function getPlayerStatus(p) {
      let statusTag = "";
      let isOut = false;

      if (gameState.phase === "lobby") {
        statusTag = `<span class="tag tag-ready">Ready</span>`;
      } else if (p.spectating) {
        isOut = true;
        statusTag = `<span class="tag tag-out">Spectating</span>`;
      } else if (gameState.phase === "reveal" && p.lastResult) {
        if (p.lastResult === "survived") {
          statusTag = `<span class="tag tag-ok">${formatGuessLabel(p.lastGuess)} ✓</span>`;
        } else {
          isOut = true;
          statusTag = `<span class="tag tag-bad">${formatGuessLabel(p.lastGuess)} ✕</span>`;
        }
      } else if (p.alive) {
        if (p.currentGuess) {
          statusTag = `<span class="tag tag-guess-${p.currentGuess}">${formatGuessLabel(
            p.currentGuess
          )}</span>`;
        } else {
          statusTag = `<span class="tag tag-thinking">Choosing…</span>`;
        }
      } else {
        isOut = true;
        statusTag = `<span class="tag tag-out">Out (${p.streak})</span>`;
      }

      return { statusTag, isOut };
    }

    // --- Oval Table Seats (Large Screens) ---
    if (el.tableSeats) {
      // Stable seat order (by join time, then id) rotated so current player sits at bottom center
      const seatOrder = playersArr.slice().sort((a, b) => {
        const ta = a.joinedAt || 0;
        const tb = b.joinedAt || 0;
        if (ta !== tb) return ta - tb;
        return a.id.localeCompare(b.id);
      });
      const myIdx = seatOrder.findIndex((p) => p.id === myId);
      const rotated =
        myIdx > 0
          ? seatOrder.slice(myIdx).concat(seatOrder.slice(0, myIdx))
          : seatOrder;

      const count = rotated.length;
      const rx = count <= 4 ? 46 : 47;
      const ry = count <= 4 ? 44 : 45;

      el.tableSeats.innerHTML = rotated
        .map((p, i) => {
          const isMe = p.id === myId;
          const isP_Host = p.id === hostId;
          const best = Math.max(
            p.bestStreak || 0,
            (gameState.bestStreaks && gameState.bestStreaks[nameKey(p.name)]) || 0
          );
          const { statusTag, isOut } = getPlayerStatus(p);

          const angle = Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, count);
          const leftPct = 50 + rx * Math.cos(angle);
          const topPct = 50 + ry * Math.sin(angle);
          const isTopHalf = Math.sin(angle) < -0.25;

          const seatClasses = [
            "table-seat",
            isMe ? "seat-me" : "",
            isP_Host ? "seat-dealer" : "",
            isOut ? "seat-out" : "",
            isTopHalf ? "seat-top" : "seat-bottom",
          ]
            .filter(Boolean)
            .join(" ");

          return `
            <div class="${seatClasses}" style="left: ${leftPct.toFixed(2)}%; top: ${topPct.toFixed(2)}%;">
              <div class="seat-bubble">${statusTag}</div>
              <div class="seat-avatar-wrap">
                ${AV.renderAvatarHtml(p.avatar, "avatar-md")}
                ${
                  gameState.phase !== "lobby" && p.alive
                    ? `<span class="seat-streak" title="Current streak">🔥${p.streak}</span>`
                    : ""
                }
                ${isP_Host ? `<span class="seat-dealer-chip">DEALER</span>` : ""}
              </div>
              <div class="seat-plate">
                <div class="seat-name">${escapeHtml(p.name)}${isMe ? " <em>(you)</em>" : ""}</div>
                <div class="seat-best">Best ${best}</div>
              </div>
            </div>
          `;
        })
        .join("");
    }

    // --- Players Roster (Compact / Mobile Sidebar) ---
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
        const best = Math.max(
          p.bestStreak || 0,
          (gameState.bestStreaks && gameState.bestStreaks[nameKey(p.name)]) || 0
        );
        const { statusTag, isOut } = getPlayerStatus(p);
        const rowClass = isOut ? "player-row is-out" : "player-row";

        return `
          <div class="${rowClass}">
            <div class="player-info">
              ${AV.renderAvatarHtml(p.avatar, "avatar-sm")}
              <div class="player-name-col">
                <div class="player-top-line">
                  <span class="player-name">${escapeHtml(p.name)}${isMe ? " <em>(you)</em>" : ""}</span>
                  ${isP_Host ? `<span class="host-chip">DEALER</span>` : ""}
                </div>
                <span class="best-sub">Best streak: <strong>${best}</strong></span>
              </div>
            </div>
            <div class="player-meta">
              ${
                gameState.phase !== "lobby" && p.alive
                  ? `<span class="streak-chip" title="Current streak">🔥 ${p.streak}</span>`
                  : ""
              }
              ${statusTag}
            </div>
          </div>
        `;
      })
      .join("");

    // --- The Same Hall of Fame ---
    const hof = Array.isArray(gameState.sameHallOfFame) ? gameState.sameHallOfFame : [];
    el.hofBox.classList.toggle("has-inductees", hof.length > 0);
    if (hof.length === 0) {
      el.hofList.innerHTML = "";
    } else {
      el.hofList.innerHTML = hof
        .map((entry) => {
          const prevCls = entry.previousCard && entry.previousCard.color === "red" ? "pair-red" : "";
          const curCls = entry.card && entry.card.color === "red" ? "pair-red" : "";
          const pairHtml =
            entry.previousCard && entry.card
              ? `<span class="${prevCls}">${entry.previousCard.rank}${entry.previousCard.suit}</span> = <span class="${curCls}">${entry.card.rank}${entry.card.suit}</span>`
              : "SAME";
          return `
            <div class="hof-entry">
              <span class="hof-name">🏆 ${escapeHtml(entry.name)}</span>
              <span class="hof-pair">${pairHtml}</span>
            </div>
          `;
        })
        .join("");
    }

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

  // --- Same Hall of Fame Celebration Graphics & Fanfare ---
  let confettiAnimId = null;

  function playSameFanfare() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + i * 0.09);
        gain.gain.setValueAtTime(0.001, now + i * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.16, now + i * 0.09 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.09 + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.09);
        osc.stop(now + i * 0.09 + 0.6);
      });
    } catch (_) {
      // Audio blocked or unsupported — fail silently
    }
  }

  function fireConfettiBurst() {
    const canvas = el.celebrationCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (confettiAnimId) cancelAnimationFrame(confettiAnimId);

    const colors = ["#ffd86b", "#ffae2b", "#fff4c2", "#ff595e", "#38c172", "#4cc9f0", "#ffffff"];
    const particles = [];

    function spawnBurst(originX, originY, count, spreadRad, baseAngle, speedMin, speedMax) {
      for (let i = 0; i < count; i++) {
        const angle = baseAngle + (Math.random() - 0.5) * spreadRad;
        const speed = speedMin + Math.random() * (speedMax - speedMin);
        particles.push({
          x: originX,
          y: originY,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: 5 + Math.random() * 7,
          color: colors[Math.floor(Math.random() * colors.length)],
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 0.25,
          life: 1,
          decay: 0.007 + Math.random() * 0.007,
          shape: Math.random() < 0.35 ? "star" : "rect",
        });
      }
    }

    // Center golden starburst + dual side cannons
    spawnBurst(width * 0.5, height * 0.45, 75, Math.PI * 2, 0, 4, 14);
    spawnBurst(width * 0.1, height * 0.75, 45, 0.9, -Math.PI * 0.35, 8, 17);
    spawnBurst(width * 0.9, height * 0.75, 45, 0.9, -Math.PI * 0.65, 8, 17);

    function drawStar(c, r) {
      c.beginPath();
      for (let i = 0; i < 5; i++) {
        const a = (i * 4 * Math.PI) / 5 - Math.PI / 2;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.closePath();
      c.fill();
    }

    function tick() {
      ctx.clearRect(0, 0, width, height);
      let alive = 0;
      for (const p of particles) {
        if (p.life <= 0) continue;
        alive++;
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.24; // gravity
        p.vx *= 0.985;
        p.rot += p.vrot;
        p.life -= p.decay;

        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.shape === "star") {
          drawStar(ctx, p.size * 0.75);
        } else {
          ctx.fillRect(-p.size / 2, -p.size * 0.35, p.size, p.size * 0.7);
        }
        ctx.restore();
      }
      if (alive > 0) {
        confettiAnimId = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, width, height);
        confettiAnimId = null;
      }
    }

    confettiAnimId = requestAnimationFrame(tick);
  }

  function showSameCelebration(inductees, prevCard, curCard) {
    if (!el.sameAnnouncement) return;
    clearTimeout(sameBannerTimer);

    const names = inductees.map(escapeHtml).join(" & ");
    const verb = inductees.length === 1 ? "HAS ENTERED" : "HAVE ENTERED";
    const prevCls = prevCard && prevCard.color === "red" ? "pair-red" : "";
    const curCls = curCard && curCard.color === "red" ? "pair-red" : "";
    const pairHtml =
      prevCard && curCard
        ? `<span class="${prevCls}">${prevCard.rank}${prevCard.suit}</span><span class="eq-sign">=</span><span class="${curCls}">${curCard.rank}${curCard.suit}</span>`
        : "SAME!";

    el.sameAnnouncement.innerHTML = `
      <div class="same-banner-card">
        <div class="same-banner-inner">
          <div class="same-eyebrow">★ LEGENDARY CALL ★</div>
          <h2 class="same-title">THE SAME HALL OF FAME</h2>
          <div class="same-pair-badge">${pairHtml}</div>
          <div class="same-inductees">🏆 ${names}</div>
          <p class="same-sub">${verb} THE SAME HALL OF FAME!</p>
        </div>
      </div>
    `;

    el.sameAnnouncement.classList.remove("hidden");
    fireConfettiBurst();
    playSameFanfare();

    sameBannerTimer = setTimeout(() => {
      hideSameCelebration();
    }, 4300);
  }

  function hideSameCelebration() {
    clearTimeout(sameBannerTimer);
    if (el.sameAnnouncement) {
      el.sameAnnouncement.classList.add("hidden");
    }
  }

  // --- Avatar Customizer ---
  function renderEntryAvatar() {
    if (el.entryAvatarPreview) {
      el.entryAvatarPreview.innerHTML = AV.renderAvatarHtml(myAvatar, "avatar-lg");
    }
  }

  function applyMyAvatar(nextAvatar) {
    myAvatar = AV.normalizeAvatar(nextAvatar);
    AV.saveAvatar(myAvatar);
    renderEntryAvatar();
    if (el.avatarModal && !el.avatarModal.classList.contains("hidden")) {
      renderAvatarModal();
    }
    if (transport) {
      if (gameState.players[myId]) {
        gameState.players[myId].avatar = myAvatar;
      }
      transport.send("update_avatar", { playerId: myId, avatar: myAvatar });
      render();
    }
  }

  function renderAvatarModal() {
    if (!el.modalAvatarPreview || !el.avatarControls) return;
    el.modalAvatarPreview.innerHTML = AV.renderAvatarHtml(myAvatar, "avatar-xl");

    const faceButtons = AV.FACES.map(
      (f) =>
        `<button type="button" class="av-opt ${myAvatar.face === f ? "active" : ""}" data-av-key="face" data-av-val="${f}">${f}</button>`
    ).join("");

    const hatButtons = AV.HATS.map(
      (h) =>
        `<button type="button" class="av-opt ${myAvatar.hat === h.id ? "active" : ""}" data-av-key="hat" data-av-val="${h.id}" title="${h.label}">${
          h.id || "∅"
        }</button>`
    ).join("");

    const glassesButtons = AV.GLASSES.map(
      (g) =>
        `<button type="button" class="av-opt ${myAvatar.glasses === g.id ? "active" : ""}" data-av-key="glasses" data-av-val="${g.id}" title="${g.label}">${
          g.id || "∅"
        }</button>`
    ).join("");

    const hairButtons = AV.HAIR_STYLES.map(
      (h) =>
        `<button type="button" class="av-opt av-opt-text ${myAvatar.hair === h.id ? "active" : ""}" data-av-key="hair" data-av-val="${h.id}">${h.label}</button>`
    ).join("");

    const hairColorButtons = AV.HAIR_COLORS.map(
      (c) =>
        `<button type="button" class="av-swatch ${myAvatar.hairColor === c.id ? "active" : ""}" data-av-key="hairColor" data-av-val="${c.id}" style="background:${c.id}" title="${c.label}"></button>`
    ).join("");

    const bgButtons = AV.BG_COLORS.map(
      (c) =>
        `<button type="button" class="av-swatch ${myAvatar.bg === c ? "active" : ""}" data-av-key="bg" data-av-val="${c}" style="background:${c}"></button>`
    ).join("");

    el.avatarControls.innerHTML = `
      <div class="av-group">
        <div class="av-label">Face</div>
        <div class="av-grid">${faceButtons}</div>
      </div>
      <div class="av-group">
        <div class="av-label">Hat</div>
        <div class="av-grid">${hatButtons}</div>
      </div>
      <div class="av-group">
        <div class="av-label">Glasses</div>
        <div class="av-grid">${glassesButtons}</div>
      </div>
      <div class="av-group">
        <div class="av-label">Hair Style</div>
        <div class="av-grid">${hairButtons}</div>
      </div>
      <div class="av-group">
        <div class="av-label">Hair Color</div>
        <div class="av-swatches">${hairColorButtons}</div>
      </div>
      <div class="av-group">
        <div class="av-label">Badge Color</div>
        <div class="av-swatches">${bgButtons}</div>
      </div>
    `;

    el.avatarControls.querySelectorAll("[data-av-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.avKey;
        const val = btn.dataset.avVal;
        applyMyAvatar({ ...myAvatar, [key]: val });
      });
    });
  }

  function openAvatarModal() {
    if (!el.avatarModal) return;
    el.avatarModal.classList.remove("hidden");
    renderAvatarModal();
  }

  function closeAvatarModal() {
    if (!el.avatarModal) return;
    el.avatarModal.classList.add("hidden");
  }

  // --- Entry Screen & Topbar Events ---
  function init() {
    renderEntryAvatar();

    const savedName = localStorage.getItem("morgans_run_name");
    if (savedName) el.nameInput.value = savedName;

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get("room");
    if (urlRoom) {
      el.roomInput.value = urlRoom.toUpperCase();
    }

    if (el.entryCustomizeBtn) {
      el.entryCustomizeBtn.addEventListener("click", openAvatarModal);
    }
    if (el.entryRandomBtn) {
      el.entryRandomBtn.addEventListener("click", () => applyMyAvatar(AV.randomAvatar()));
    }
    if (el.gameCustomizeBtn) {
      el.gameCustomizeBtn.addEventListener("click", openAvatarModal);
    }
    if (el.modalRandomBtn) {
      el.modalRandomBtn.addEventListener("click", () => applyMyAvatar(AV.randomAvatar()));
    }
    if (el.avatarModalClose) {
      el.avatarModalClose.addEventListener("click", closeAvatarModal);
    }
    if (el.avatarModalDone) {
      el.avatarModalDone.addEventListener("click", closeAvatarModal);
    }
    if (el.avatarModal) {
      el.avatarModal.addEventListener("click", (e) => {
        if (e.target === el.avatarModal) closeAvatarModal();
      });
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
