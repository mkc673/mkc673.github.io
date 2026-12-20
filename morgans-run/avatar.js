// Customizable layered emoji + SVG hair avatar system for Morgan's Run.
// Each face has calibrated eye/head anchor metrics so glasses, hair, and hats sit naturally.

(function () {
  const AVATAR_STORAGE_KEY = "morgans_run_avatar_v1";

  // Calibrated anchor offsets (% of avatar circle size):
  // - glassesY: vertical center of eyes (default 49%)
  // - glassesScale: width scale for glasses (default 1.0)
  // - hairY: vertical shift for hair SVG (default 11%)
  // - hairScale: scale for hair SVG (default 0.78)
  // - hatY: base top offset for hats (default 0%)
  // - builtInGlasses / builtInHat: skipped by randomAvatar() to avoid awkward double-stacking
  const FACE_METRICS = {
    "😀": { glassesY: 48, glassesScale: 0.98, hairY: 11, hairScale: 0.76, hatY: 0 },
    "😎": { glassesY: 49, glassesScale: 0.98, hairY: 11, hairScale: 0.76, hatY: 0, builtInGlasses: true },
    "😏": { glassesY: 49, glassesScale: 0.98, hairY: 11, hairScale: 0.76, hatY: 0 },
    "🥳": { glassesY: 52, glassesScale: 0.95, hairY: 14, hairScale: 0.74, hatY: 3, builtInHat: true },
    "🤓": { glassesY: 49, glassesScale: 0.98, hairY: 11, hairScale: 0.76, hatY: 0, builtInGlasses: true },
    "🧐": { glassesY: 49, glassesScale: 0.98, hairY: 11, hairScale: 0.76, hatY: 0, builtInGlasses: true },
    "🤠": { glassesY: 56, glassesScale: 0.92, hairY: 17, hairScale: 0.72, hatY: -2, builtInHat: true },
    "😈": { glassesY: 52, glassesScale: 0.96, hairY: 14, hairScale: 0.75, hatY: 2 },
    "👽": { glassesY: 52, glassesScale: 0.94, hairY: 11, hairScale: 0.74, hatY: -1 },
    "🤖": { glassesY: 54, glassesScale: 0.94, hairY: 15, hairScale: 0.74, hatY: 2 },
    "🦊": { glassesY: 56, glassesScale: 0.94, hairY: 17, hairScale: 0.72, hatY: 3 },
    "🐱": { glassesY: 53, glassesScale: 0.96, hairY: 16, hairScale: 0.74, hatY: 2 },
    "🐶": { glassesY: 51, glassesScale: 0.94, hairY: 14, hairScale: 0.74, hatY: 1 },
    "🐸": { glassesY: 39, glassesScale: 1.02, hairY: 8, hairScale: 0.78, hatY: -3 },
    "🦁": { glassesY: 50, glassesScale: 0.92, hairY: 10, hairScale: 0.78, hatY: -1 },
    "🐼": { glassesY: 56, glassesScale: 0.94, hairY: 15, hairScale: 0.74, hatY: 2 },
    "👻": { glassesY: 43, glassesScale: 0.88, hairY: 9, hairScale: 0.72, hatY: -2 },
    "💀": { glassesY: 52, glassesScale: 0.94, hairY: 10, hairScale: 0.74, hatY: -1 },
    "🐵": { glassesY: 46, glassesScale: 0.92, hairY: 11, hairScale: 0.74, hatY: 0 },
    "🐙": { glassesY: 49, glassesScale: 0.92, hairY: 9, hairScale: 0.76, hatY: -1 },
  };

  const FACES = Object.keys(FACE_METRICS);

  const HATS = [
    { id: "", label: "None", yOffset: 0, scale: 1 },
    { id: "🎩", label: "Top Hat", yOffset: -11, scale: 1.0 },
    { id: "👑", label: "Crown", yOffset: -6, scale: 0.95 },
    { id: "🧢", label: "Cap", yOffset: -3, scale: 0.98 },
    { id: "🎓", label: "Grad", yOffset: -5, scale: 1.0 },
    { id: "👒", label: "Sun Hat", yOffset: -3, scale: 1.06 },
    { id: "🪖", label: "Helmet", yOffset: 0, scale: 1.02 },
    { id: "🎀", label: "Bow", yOffset: -2, scale: 0.84 },
    { id: "🎧", label: "Headphones", yOffset: 24, scale: 1.38 },
    { id: "🌟", label: "Star", yOffset: -7, scale: 0.82 },
  ];

  const HAT_MAP = Object.fromEntries(HATS.map((h) => [h.id, h]));

  const GLASSES = [
    { id: "", label: "None" },
    { id: "🕶️", label: "Shades" },
    { id: "👓", label: "Glasses" },
    { id: "🥽", label: "Goggles" },
  ];

  const HAIR_STYLES = [
    { id: "none", label: "None" },
    { id: "spiky", label: "Spiky" },
    { id: "curly", label: "Curly" },
    { id: "swoop", label: "Swoop" },
    { id: "bob", label: "Bob" },
    { id: "mohawk", label: "Mohawk" },
    { id: "afro", label: "Afro" },
  ];

  const HAIR_COLORS = [
    { id: "#1c1917", label: "Black" },
    { id: "#5c3a21", label: "Brown" },
    { id: "#d9a441", label: "Blonde" },
    { id: "#b84523", label: "Auburn" },
    { id: "#cbd5e1", label: "Silver" },
    { id: "#e11d48", label: "Crimson" },
    { id: "#3b82f6", label: "Blue" },
    { id: "#a855f7", label: "Purple" },
    { id: "#10b981", label: "Emerald" },
  ];

  const BG_COLORS = [
    "#1e40af",
    "#0f766e",
    "#7c2d12",
    "#6b21a8",
    "#9f1239",
    "#166534",
    "#334155",
    "#854d0e",
    "#1d4ed8",
    "#0e7490",
  ];

  function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function randomAvatar() {
    const face = pickRandom(FACES);
    const meta = FACE_METRICS[face] || {};
    const hat = !meta.builtInHat && Math.random() < 0.55 ? pickRandom(HATS.slice(1)).id : "";
    const glasses = !meta.builtInGlasses && Math.random() < 0.4 ? pickRandom(GLASSES.slice(1)).id : "";
    const hair = !meta.builtInHat && Math.random() < 0.65 ? pickRandom(HAIR_STYLES.slice(1)).id : "none";
    return {
      face,
      hat,
      glasses,
      hair,
      hairColor: pickRandom(HAIR_COLORS).id,
      bg: pickRandom(BG_COLORS),
    };
  }

  function normalizeAvatar(av) {
    if (!av || typeof av !== "object") return randomAvatar();
    return {
      face: FACES.includes(av.face) ? av.face : FACES[0],
      hat: HATS.some((h) => h.id === av.hat) ? av.hat : "",
      glasses: GLASSES.some((g) => g.id === av.glasses) ? av.glasses : "",
      hair: HAIR_STYLES.some((h) => h.id === av.hair) ? av.hair : "none",
      hairColor: HAIR_COLORS.some((c) => c.id === av.hairColor) ? av.hairColor : HAIR_COLORS[0].id,
      bg: BG_COLORS.includes(av.bg) ? av.bg : BG_COLORS[0],
    };
  }

  function loadOrCreateAvatar() {
    try {
      const raw = localStorage.getItem(AVATAR_STORAGE_KEY);
      if (raw) {
        return normalizeAvatar(JSON.parse(raw));
      }
    } catch (_) {
      // ignore storage errors
    }
    const fresh = randomAvatar();
    saveAvatar(fresh);
    return fresh;
  }

  function saveAvatar(av) {
    try {
      localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(av));
    } catch (_) {
      // ignore storage errors
    }
  }

  function renderHairSvg(style, color, behindFace) {
    if (!style || style === "none") return "";
    const fill = color || "#1c1917";
    let path = "";

    if (style === "spiky") {
      path = `<path d="M18 42 L24 16 L35 28 L45 10 L55 27 L66 12 L74 28 L82 18 L84 42 Q50 30 18 42 Z" fill="${fill}"/>`;
    } else if (style === "curly") {
      path = `
        <g fill="${fill}">
          <circle cx="26" cy="34" r="10"/>
          <circle cx="38" cy="25" r="11"/>
          <circle cx="50" cy="22" r="12"/>
          <circle cx="62" cy="25" r="11"/>
          <circle cx="74" cy="34" r="10"/>
        </g>`;
    } else if (style === "swoop") {
      path = `<path d="M18 44 C18 16 48 10 74 18 C84 22 86 33 82 40 C66 29 38 29 18 44 Z" fill="${fill}"/>`;
    } else if (style === "bob") {
      path = `<path d="M12 72 C10 24 26 10 50 10 C74 10 90 24 88 72 L78 68 C78 36 67 26 50 26 C33 26 22 36 22 68 Z" fill="${fill}"/>`;
    } else if (style === "mohawk") {
      path = `<path d="M40 34 L38 10 L46 16 L50 4 L54 16 L62 10 L60 34 Q50 28 40 34 Z" fill="${fill}"/>`;
    } else if (style === "afro") {
      path = `
        <g fill="${fill}">
          <circle cx="50" cy="28" r="24"/>
          <circle cx="27" cy="35" r="17"/>
          <circle cx="73" cy="35" r="17"/>
          <circle cx="20" cy="50" r="13"/>
          <circle cx="80" cy="50" r="13"/>
        </g>`;
    }

    const cls = behindFace ? "avatar-hair-svg hair-behind" : "avatar-hair-svg";
    return `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true">${path}</svg>`;
  }

  function renderAvatarHtml(av, sizeClass = "avatar-md") {
    const a = normalizeAvatar(av);
    const meta = FACE_METRICS[a.face] || {
      glassesY: 49,
      glassesScale: 0.96,
      hairY: 11,
      hairScale: 0.76,
      hatY: 0,
    };
    const hatInfo = HAT_MAP[a.hat] || { yOffset: 0, scale: 1 };
    const hatTopPct = meta.hatY + hatInfo.yOffset;
    const behindFace = a.hair === "afro" || a.hair === "bob";

    const styleVars = [
      `--avatar-bg: ${a.bg}`,
      `--glasses-y: ${meta.glassesY}%`,
      `--glasses-scale: ${meta.glassesScale}`,
      `--hair-y: ${meta.hairY}%`,
      `--hair-scale: ${meta.hairScale}`,
      `--hat-top: ${hatTopPct}%`,
      `--hat-scale: ${hatInfo.scale}`,
    ].join("; ");

    return `
      <div class="avatar-badge ${sizeClass}" style="${styleVars}">
        <div class="avatar-circle">
          ${renderHairSvg(a.hair, a.hairColor, behindFace)}
          <span class="avatar-face">${a.face}</span>
          ${a.glasses ? `<span class="avatar-glasses">${a.glasses}</span>` : ""}
        </div>
        ${a.hat ? `<span class="avatar-hat">${a.hat}</span>` : ""}
      </div>
    `;
  }

  window.MORGANS_AVATAR = {
    FACES,
    FACE_METRICS,
    HATS,
    GLASSES,
    HAIR_STYLES,
    HAIR_COLORS,
    BG_COLORS,
    randomAvatar,
    normalizeAvatar,
    loadOrCreateAvatar,
    saveAvatar,
    renderAvatarHtml,
  };
})();
