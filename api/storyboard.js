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
  return svg
    .trim()
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(href|xlink:href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "");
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
  if (rawPrompt.length > 350) {
    return res.status(400).json({ error: "Prompt must be 350 characters or fewer." });
  }

  const parsedPanels = Math.floor(Number(body.panels));
  const panelCount = Number.isFinite(parsedPanels) ? Math.max(8, Math.min(15, parsedPanels)) : 12;
  const parsedFps = Number(body.fps);
  const fps = ALLOWED_FPS.includes(parsedFps) ? parsedFps : 12;
  const rawGenre = typeof body.genre === "string" ? body.genre.toLowerCase().trim() : "none";
  const genre = ALLOWED_GENRES.includes(rawGenre) ? rawGenre : "none";

  const instruction = [
    `You are a cinematographer creating a dramatic stop-motion LEGO storyboard (${fps} fps target).`,
    `Create EXACTLY ${panelCount} sequential panels for: "${rawPrompt}"`,
    `Return ONLY a JSON array of ${panelCount} objects with:`,
    `- "number": 1 to ${panelCount}`,
    `- "caption": concise 1-sentence museum caption (exact action + camera angle).`,
    `- "svg": crisp editorial SVG string with viewBox="0 0 320 180" (no <script>, <style>, external links, or text labels).`,
    `Composition rules (aim for 10 to 18 clean elements per SVG, under 1800 chars):`,
    `- Palette/lighting tint strictly: ${GENRE_PALETTES[genre]}.`,
    `- Build 3 depth layers in EVERY frame: (1) architectural/environment background (horizon, arches, skyline, trunks, ribs, ledges), (2) expressive LEGO minifig silhouettes (distinct head/stud, angled arms & legs in real action poses, hair/helmet/cape) plus recognizable prompt props using <path>/<polygon>, (3) translucent directional lighting cone + matching cast ground shadow.`,
    `- Vary framing boldly across beats (extreme wide, low-angle hero, close-up, macro prop, over-the-shoulder, Dutch tilt, backlit silhouette, dynamic diagonal action, high-angle aftermath).`
  ].join("\n");


  const primary = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const modelsToTry = Array.from(new Set([primary, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.6-flash"]));

  let lastStatus = 502;
  let lastError = "Unable to reach Gemini API.";

  for (const model of modelsToTry) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    try {
      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: instruction }] }],
          generationConfig: {
            responseMimeType: "application/json",
            thinkingConfig: { thinkingLevel: "LOW" }
          }
        })
      });

      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        lastStatus = upstream.status;
        lastError = data?.error?.message || "Upstream Gemini API error.";
        if (upstream.status === 429 || upstream.status === 503 || upstream.status === 404) continue;
        return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({ error: lastError });
      }

      const parts = data?.candidates?.[0]?.content?.parts;
      const jsonText = Array.isArray(parts) ? parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("") : "";
      if (!jsonText) continue;

      let parsed;
      try {
        parsed = JSON.parse(jsonText);
      } catch (e) {
        continue;
      }

      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.panels) ? parsed.panels : null);
      if (!list || list.length === 0) continue;

      const safePanels = list.slice(0, panelCount).map((item, idx) => ({
        number: idx + 1,
        caption: typeof item?.caption === "string" ? item.caption.trim().slice(0, 260) : `Shot ${idx + 1}`,
        svg: sanitizePanelSvg(item?.svg)
      })).filter((p) => p.svg.includes("<svg"));

      if (safePanels.length > 0) {
        return res.status(200).json({ panels: safePanels });
      }
    } catch (err) {
      lastStatus = 504;
      lastError = "Model timed out or failed to respond.";
    }
  }

  return res.status(lastStatus).json({ error: lastError });
};
