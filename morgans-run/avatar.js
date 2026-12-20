// Customizable layered emoji + SVG hair avatar system for Morgan's Run.

(function () {
  const AVATAR_STORAGE_KEY = "morgans_run_avatar_v1";

  const FACES = [
    "😀", "😎", "😏", "🥳", "🤓", "🧐", "🤠", "😈",
    "👽", "🤖", "🦊", "🐱", "🐶", "🐸", "🦁", "🐼",
    "👻", "💀", "🐵", "🐙",
  ];

  const HATS = [
    { id: "", label: "None" },
    { id: "🎩", label: "Top Hat" },
    { id: "👑", label: "Crown" },
    { id: "🧢", label: "Cap" },
    { id: "🎓", label: "Grad" },
    { id: "👒", label: "Sun Hat" },
    { id: "🪖", label: "Helmet" },
    { id: "🎀", label: "Bow" },
    { id: "🎧", label: "Headphones" },
    { id: "🌟", label: "Star" },
  ];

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
    // 55% chance of hat, 35% chance of glasses, 65% chance of hair
    const hat = Math.random() < 0.55 ? pickRandom(HATS.slice(1)).id : "";
    const glasses = Math.random() < 0.35 ? pickRandom(GLASSES.slice(1)).id : "";
    const hair = Math.random() < 0.65 ? pickRandom(HAIR_STYLES.slice(1)).id : "none";
    return {
      face: pickRandom(FACES),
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

  function renderHairSvg(style, color) {
    if (!style || style === "none") return "";
    const fill = color || "#1c1917";
    let path = "";

    if (style === "spiky") {
      path = `<path d="M16 42 L22 14 L34 28 L44 8 L54 27 L66 10 L74 28 L84 18 L86 42 Q50 30 16 42 Z" fill="${fill}"/>`;
    } else if (style === "curly") {
      path = `
        <g fill="${fill}">
          <circle cx="24" cy="32" r="11"/>
          <circle cx="37" cy="23" r="12"/>
          <circle cx="51" cy="20" r="13"/>
          <circle cx="65" cy="23" r="12"/>
          <circle cx="77" cy="32" r="11"/>
        </g>`;
    } else if (style === "swoop") {
      path = `<path d="M16 44 C16 14 48 6 76 16 C86 20 88 32 84 40 C68 28 38 28 16 44 Z" fill="${fill}"/>`;
    } else if (style === "bob") {
      path = `<path d="M14 66 C12 24 28 12 50 12 C72 12 88 24 86 66 L76 62 C76 34 66 28 50 28 C34 28 24 34 24 62 Z" fill="${fill}"/>`;
    } else if (style === "mohawk") {
      path = `<path d="M40 34 L38 10 L46 16 L50 4 L54 16 L62 10 L60 34 Q50 28 40 34 Z" fill="${fill}"/>`;
    } else if (style === "afro") {
      path = `
        <g fill="${fill}">
          <circle cx="50" cy="24" r="22"/>
          <circle cx="28" cy="30" r="16"/>
          <circle cx="72" cy="30" r="16"/>
          <circle cx="20" cy="44" r="12"/>
          <circle cx="80" cy="44" r="12"/>
        </g>`;
    }

    return `<svg class="avatar-hair-svg" viewBox="0 0 100 100" aria-hidden="true">${path}</svg>`;
  }

  function renderAvatarHtml(av, sizeClass = "avatar-md") {
    const a = normalizeAvatar(av);
    return `
      <div class="avatar-badge ${sizeClass}" style="--avatar-bg: ${a.bg}">
        <div class="avatar-circle">
          ${renderHairSvg(a.hair, a.hairColor)}
          <span class="avatar-face">${a.face}</span>
          ${a.glasses ? `<span class="avatar-glasses">${a.glasses}</span>` : ""}
        </div>
        ${a.hat ? `<span class="avatar-hat">${a.hat}</span>` : ""}
      </div>
    `;
  }

  window.MORGANS_AVATAR = {
    FACES,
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
