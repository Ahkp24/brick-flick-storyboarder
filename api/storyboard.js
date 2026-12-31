const ALLOWED_FPS = [12, 15, 24];
const ALLOWED_GENRES = ["none", "action", "comedy", "noir", "scifi", "suspense"];
const ALLOWED_SHOTS = [
  "extreme_wide", "wide", "medium", "closeup", "extreme_closeup",
  "ots", "low_angle", "high_angle", "dutch", "silhouette"
];
const ALLOWED_SETTINGS = [
  "western", "city", "rooftop", "alley", "interior", "castle", "forest",
  "lab", "space", "desert", "volcano", "ocean", "museum", "kitchen"
];
const ALLOWED_LIGHTS = ["overhead", "left", "right", "backlight", "uplight", "diagonal"];
const ALLOWED_POSES = [
  "stand", "walk", "run", "crouch", "draw", "point",
  "aim", "hero", "recoil", "fall", "sit", "reach"
];
const ALLOWED_HATS = [
  "none", "cowboy", "helmet", "astronaut", "hood",
  "crown", "chef", "cap", "tophat", "visor"
];
const ALLOWED_ROLES = ["hero", "villain", "other"];
const ALLOWED_FACINGS = ["left", "right"];
const ALLOWED_PROPS = [
  "revolver", "muzzle", "sword", "laser", "tumbleweed", "diamond", "box",
  "car", "cake", "lamp", "door", "pillar", "rock", "tree", "table",
  "airtank", "mug", "key", "explosion", "spur", "crate", "flag"
];

function clamp(num, min, max, fallback) {
  const n = Number(num);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function pickEnum(val, list, fallback) {
  if (typeof val !== "string") return fallback;
  const v = val.toLowerCase().trim();
  return list.includes(v) ? v : fallback;
}

function sanitizeScene(item, index) {
  const actorsRaw = Array.isArray(item?.actors) ? item.actors.slice(0, 3) : [];
  const actors = actorsRaw
    .filter((a) => a && typeof a === "object")
    .map((a) => ({
      x: Number(clamp(a.x, 0.1, 0.9, 0.5).toFixed(3)),
      y: Number(clamp(a.y, 0.45, 0.92, 0.78).toFixed(3)),
      scale: Number(clamp(a.scale, 0.45, 1.5, 0.95).toFixed(3)),
      facing: pickEnum(a.facing, ALLOWED_FACINGS, "right"),
      pose: pickEnum(a.pose, ALLOWED_POSES, "stand"),
      hat: pickEnum(a.hat, ALLOWED_HATS, "none"),
      role: pickEnum(a.role, ALLOWED_ROLES, "hero")
    }));

  const propsRaw = Array.isArray(item?.props) ? item.props.slice(0, 4) : [];
  const props = propsRaw
    .filter((p) => p && typeof p === "object")
    .map((p) => ({
      type: pickEnum(p.type, ALLOWED_PROPS, "box"),
      x: Number(clamp(p.x, 0.05, 0.95, 0.5).toFixed(3)),
      y: Number(clamp(p.y, 0.1, 0.95, 0.75).toFixed(3)),
      scale: Number(clamp(p.scale, 0.3, 2.0, 1.0).toFixed(3)),
      angle: Math.round(clamp(p.angle, -180, 180, 0))
    }));

  return {
    number: index + 1,
    caption: typeof item?.caption === "string" ? item.caption.trim().slice(0, 260) : `Shot ${index + 1}`,
    shot: pickEnum(item?.shot, ALLOWED_SHOTS, "medium"),
    setting: pickEnum(item?.setting, ALLOWED_SETTINGS, "city"),
    light: pickEnum(item?.light, ALLOWED_LIGHTS, "overhead"),
    actors,
    props
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Server is missing GEMINI_API_KEY configuration." });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      return res.status(400).json({ error: "Invalid JSON body." });
    }
  }
  if (!body || typeof body !== "object") {
    return res.status(400).json({ error: "Request body must be a JSON object." });
  }

  const rawPrompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!rawPrompt) {
    return res.status(400).json({ error: "Please provide a non-empty story prompt." });
  }
  if (rawPrompt.length > 500) {
    return res.status(400).json({ error: "Prompt must be 500 characters or fewer." });
  }

  const parsedPanels = Math.floor(Number(body.panels));
  const panelCount = Number.isFinite(parsedPanels)
    ? Math.max(8, Math.min(15, parsedPanels))
    : 12;

  const parsedFps = Number(body.fps);
  const fps = ALLOWED_FPS.includes(parsedFps) ? parsedFps : 12;

  const genre = pickEnum(body.genre, ALLOWED_GENRES, "none");

  const primary = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const modelsToTry = Array.from(new Set([
    primary,
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.6-flash"
  ].filter(Boolean)));

  const isSingle = body.mode === "single";
  const parsedTotal = Math.floor(Number(body.totalPanels));
  const totalPanels = Number.isFinite(parsedTotal) ? Math.max(8, Math.min(15, parsedTotal)) : panelCount;
  const parsedPanelNum = Math.floor(Number(body.panelNumber));
  const panelNumber = Number.isFinite(parsedPanelNum) ? Math.max(1, Math.min(totalPanels, parsedPanelNum)) : 1;
  const currentCaption = typeof body.currentCaption === "string" ? body.currentCaption.trim().slice(0, 260) : "";

  const instruction = isSingle
    ? [
        `You are a stop-motion LEGO cinematographer re-imagining shot ${panelNumber} of ${totalPanels} (${fps} fps, lighting mood: ${genre}).`,
        `Story prompt: "${rawPrompt}"`,
        currentCaption ? `Previous version of shot ${panelNumber}: "${currentCaption}"` : "",
        ``,
        `Return ONLY a single valid JSON scene object (NOT an array, NO SVG strings) with a fresh, more dramatic composition and camera angle than the previous version.`,
        `Schema:`,
        `{`,
        `  "number": ${panelNumber},`,
        `  "caption": "Concise 1-sentence museum caption describing the exact visual action and camera angle.",`,
        `  "shot": one of [${ALLOWED_SHOTS.join(", ")}],`,
        `  "setting": one of [${ALLOWED_SETTINGS.join(", ")}],`,
        `  "light": one of [${ALLOWED_LIGHTS.join(", ")}],`,
        `  "actors": [0 to 3 objects: { "x": 0.1..0.9, "y": 0.45..0.92, "scale": 0.45..1.5, "facing": "left"|"right", "pose": one of [${ALLOWED_POSES.join(", ")}], "hat": one of [${ALLOWED_HATS.join(", ")}], "role": "hero"|"villain"|"other" }],`,
        `  "props": [0 to 4 objects: { "type": one of [${ALLOWED_PROPS.join(", ")}], "x": 0.05..0.95, "y": 0.1..0.95, "scale": 0.3..2.0, "angle": -180..180 }]`,
        `}`
      ].filter(Boolean).join("\n")
    : [
        `You are a stop-motion LEGO cinematographer directing a ${panelCount}-panel storyboard (${fps} fps, lighting mood: ${genre}).`,
        `Story prompt: "${rawPrompt}"`,
        ``,
        `Return ONLY a valid JSON array of EXACTLY ${panelCount} scene objects. Do NOT output any SVG strings.`,
        `Each object must follow this exact schema:`,
        `{`,
        `  "number": 1..${panelCount},`,
        `  "caption": "Concise 1-sentence museum caption describing the exact visual action and camera angle.",`,
        `  "shot": one of [${ALLOWED_SHOTS.join(", ")}],`,
        `  "setting": one of [${ALLOWED_SETTINGS.join(", ")}],`,
        `  "light": one of [${ALLOWED_LIGHTS.join(", ")}],`,
        `  "actors": [0 to 3 objects: { "x": 0.1..0.9, "y": 0.45..0.92, "scale": 0.45..1.5, "facing": "left"|"right", "pose": one of [${ALLOWED_POSES.join(", ")}], "hat": one of [${ALLOWED_HATS.join(", ")}], "role": "hero"|"villain"|"other" }],`,
        `  "props": [0 to 4 objects: { "type": one of [${ALLOWED_PROPS.join(", ")}], "x": 0.05..0.95, "y": 0.1..0.95, "scale": 0.3..2.0, "angle": -180..180 }]`,
        `}`,
        ``,
        `Directing rules:`,
        `- Build a dramatic, cohesive cinematic arc from establishing shot through rising tension, inserts/close-ups, climax, and aftermath.`,
        `- Vary shot types, light directions, actor positions, scales, and poses across consecutive panels (never repeat the same composition back-to-back).`,
        `- Keep hats, props, and settings consistent with the story prompt.`
      ].join("\n");

  const payload = {
    contents: [{ role: "user", parts: [{ text: instruction }] }],
    generationConfig: {
      responseMimeType: "application/json",
      thinkingConfig: { thinkingLevel: "MINIMAL" }
    }
  };

  let lastStatus = 502;
  let lastError = "Unable to reach Gemini API.";

  for (const model of modelsToTry) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    try {
      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000)
      });

      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        lastStatus = upstream.status === 429 ? 429 : (upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502);
        lastError = upstream.status === 429
          ? "Rate limit reached. Please wait a moment and try again."
          : (data && data.error && data.error.message ? data.error.message : `Upstream error (${upstream.status}).`);
        // Retry fallback model on 404/429/5xx
        if ([404, 429, 500, 502, 503, 504].includes(upstream.status)) continue;
        return res.status(lastStatus).json({ error: lastError });
      }

      const parts = (((data.candidates || [])[0] || {}).content || {}).parts;
      const jsonText = Array.isArray(parts)
        ? parts.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("")
        : "";
      if (!jsonText) {
        lastStatus = 502;
        lastError = "Gemini returned an empty response.";
        continue;
      }

      let parsed;
      try {
        parsed = JSON.parse(jsonText);
      } catch (e) {
        lastStatus = 502;
        lastError = "Failed to parse JSON scene response from Gemini.";
        continue;
      }

      if (isSingle) {
        const singleObj = Array.isArray(parsed)
          ? parsed[0]
          : (parsed && parsed.panel && typeof parsed.panel === "object"
              ? parsed.panel
              : (parsed && Array.isArray(parsed.panels) ? parsed.panels[0] : parsed));
        if (!singleObj || typeof singleObj !== "object") {
          lastStatus = 502;
          lastError = "Gemini response did not include a storyboard panel.";
          continue;
        }
        const panel = sanitizeScene(singleObj, panelNumber - 1);
        return res.status(200).json({ panel });
      }

      const list = Array.isArray(parsed)
        ? parsed
        : (parsed && Array.isArray(parsed.panels) ? parsed.panels : null);
      if (!list || list.length === 0) {
        lastStatus = 502;
        lastError = "Gemini response did not include storyboard panels.";
        continue;
      }

      const panels = list.slice(0, panelCount).map((item, idx) => sanitizeScene(item, idx));
      return res.status(200).json({ panels });
    } catch (err) {
      lastStatus = err && err.name === "TimeoutError" ? 504 : 502;
      lastError = err && err.name === "TimeoutError"
        ? "Request timed out while generating storyboard."
        : "Unable to reach Gemini API.";
    }
  }

  return res.status(lastStatus).json({ error: lastError });
};
