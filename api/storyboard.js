const ALLOWED_FPS = [12, 15, 24];
const ALLOWED_GENRES = ["none", "action", "comedy", "noir", "scifi", "suspense"];

const GENRE_PALETTES = {
  none: "neutral charcoal (#16171c bg, #20222a gradient, soft white-gray lighting cone rgba(244,244,245,0.16), light gray accents #e5e7eb)",
  action: "warm amber tint (#1c1512 bg, #2b1e16 gradient, warm amber lighting cone rgba(245,158,11,0.22), accent #fbbf24)",
  comedy: "soft warm cream-olive tint (#1a1c18 bg, #272b23 gradient, pale yellow lighting cone rgba(253,224,71,0.19), accent #fef08a)",
  noir: "high-contrast monochrome noir (#0d0e11 bg, #1a1c22 gradient, crisp white spotlight cone rgba(255,255,255,0.23), accent #f8fafc)",
  scifi: "cool cyan-slate tint (#0f1622 bg, #19263a gradient, cool blue-cyan lighting cone rgba(56,189,248,0.21), accent #7dd3fc)",
  suspense: "muted crimson-slate tint (#191114 bg, #2b191e gradient, soft muted red lighting cone rgba(248,113,113,0.20), accent #fca5a5)"
};

function sanitizePanelSvg(svg) {
  if (typeof svg !== "string") return "";
  let clean = svg.trim();
  // Server-side defense-in-depth stripping before sending to client
  clean = clean
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(href|xlink:href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "");
  return clean;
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

  const model = (process.env.GEMINI_MODEL || "gemini-2.5-flash").trim();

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
  if (rawPrompt.length > 350) {
    return res.status(400).json({ error: "Prompt must be 350 characters or fewer." });
  }

  const parsedPanels = Math.floor(Number(body.panels));
  const panelCount = Number.isFinite(parsedPanels)
    ? Math.max(8, Math.min(15, parsedPanels))
    : 12;

  const parsedFps = Number(body.fps);
  const fps = ALLOWED_FPS.includes(parsedFps) ? parsedFps : 12;

  const rawGenre = typeof body.genre === "string" ? body.genre.toLowerCase().trim() : "none";
  const genre = ALLOWED_GENRES.includes(rawGenre) ? rawGenre : "none";
  const paletteDesc = GENRE_PALETTES[genre];

  const instruction = [
    `You are a cinematographer creating an editorial stop-motion LEGO storyboard (${fps} fps target).`,
    `Create EXACTLY ${panelCount} sequential storyboard panels for this story prompt:`,
    `"${rawPrompt}"`,
    ``,
    `Return ONLY valid JSON: an array of ${panelCount} objects, each with:`,
    `- "number": integer from 1 to ${panelCount}`,
    `- "caption": concise 1-sentence museum caption describing the exact visual action and camera angle (no fluff, varied pacing).`,
    `- "svg": a crisp, minimalist architectural SVG string with viewBox="0 0 320 180" (no <script>, no <style>, no external links, no text labels inside the SVG).`,
    ``,
    `Visual rules for EVERY SVG:`,
    `- Palette/lighting tint strictly: ${paletteDesc}.`,
    `- Build a cohesive, varied cinematic arc (extreme wide establishing, medium, close-up, macro prop insert, over-the-shoulder, low-angle, high-angle/bird's-eye, Dutch tilt rotated group, backlit silhouette, opposing split two-shot, dynamic action diagonal, quiet wide aftermath).`,
    `- Draw clean blocky minimal LEGO minifigure silhouettes (cylindrical head with tiny stud, trapezoid torso, blocky legs/arms) with distinct poses matching each beat and matching actor count (plus creature silhouettes if the prompt mentions a dragon, monster, alien, or robot).`,
    `- Draw minimal geometric environment architecture and key props directly matching the prompt.`,
    `- Include a soft directional lighting cone (overhead, side key, backlight, uplight, diagonal sweep, or spotlight pool) using translucent polygon/gradient.`,
    `- Ensure every panel has a clearly distinct composition, pose, and camera distance.`
  ].join("\n");

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  try {
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: instruction }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.8
        }
      })
    });

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      if (upstream.status === 429) {
        return res.status(429).json({ error: "Rate limit reached. Please wait a moment and try again." });
      }
      const upstreamMsg = data && data.error && data.error.message ? data.error.message : "Upstream Gemini API error.";
      return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
        error: upstreamMsg
      });
    }

    const parts = (((data.candidates || [])[0] || {}).content || {}).parts;
    const jsonText = Array.isArray(parts) ? parts.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("") : "";
    if (!jsonText) {
      return res.status(502).json({ error: "Gemini returned an empty response." });
    }

    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch (e) {
      return res.status(502).json({ error: "Failed to parse JSON storyboard response from Gemini." });
    }

    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.panels) ? parsed.panels : null);
    if (!list || list.length === 0) {
      return res.status(502).json({ error: "Gemini response did not include storyboard panels." });
    }

    const safePanels = list.slice(0, panelCount).map((item, idx) => ({
      number: idx + 1,
      caption: typeof item?.caption === "string" ? item.caption.trim().slice(0, 260) : `Shot ${idx + 1}`,
      svg: sanitizePanelSvg(item?.svg)
    })).filter((p) => p.svg.includes("<svg"));

    if (safePanels.length === 0) {
      return res.status(502).json({ error: "Gemini did not return valid SVG frames." });
    }

    return res.status(200).json({ panels: safePanels });
  } catch (err) {
    return res.status(502).json({ error: "Unable to reach Gemini API." });
  }
};
