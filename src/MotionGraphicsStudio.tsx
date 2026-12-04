import { useEffect, useRef, useState } from "react";
import { Clapperboard, Code2, ExternalLink, Headphones, ImagePlus, LoaderCircle, Mic, Search, Shapes, Sparkles, Square, Trash2, Upload, Video, WandSparkles } from "lucide-react";
import { API_BASE, apiFetch, deliverArtifactToTelegram, sanitizeArtifactFilename } from "./api";
import "./MotionGraphicsStudio.css";
import { useLanguage, translate } from "./localization";
import {
  formatW2MProject,
  parseW2MProject,
  validateOpenFilmProject as validateProject,
  type OpenFilmProject,
} from "./motionW2M";

const AI_IDLE_TIMEOUT_MS = 120_000;
const MAX_AUTOMATIC_ENVELOPE_REPAIRS = 2;

function motionEnvelopeRepairPrompt(diagnostics: string, source: string, originalInstructions = ""): string {
  return `The complete START/HTML/END envelope below failed project validation. Repair every diagnostic and return the entire corrected envelope only:
START
HTML film.html BEGIN
...complete film.html...
HTML film.html END
HTML scene-01.html BEGIN
...complete scene HTML...
HTML scene-01.html END
END
Do not output metadata commands, JSON, prose, code fences, or explanatory text. Preserve valid HTML and put all animation inside window.film.frame(t).
\n\nVALIDATION DIAGNOSTICS:\n${diagnostics}\n\nORIGINAL DESIGN AND OPENFILM REQUIREMENTS:\n${originalInstructions}\n\nSOURCE TO REPAIR:\n${source}`;}

type Provider = { id: string; name: string; model: string; is_default: boolean };
type MotionIcon = {
  id: string;
  title: string;
  collection: string;
  author: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  svg: string;
  searchQuery?: string;
};
type ImageRepairReport = { repaired: Array<{ title: string; license: string }>; missing: Array<{ source: string; reason?: string }> };
type SavedProject = { project_id: string; title: string };
type PendingContinuation = {
  providerId: string;
  message: string;
  reply: string;
  attempt: number;
  images: string[];
  repairPrompt?: string;
  repairing?: boolean;
};

type AiResponseLog = { attempt: number; status: string; reply: string; error?: string };
type Voiceover = { file: File; url: string; duration: number };
type VideoReference = {
  fileName: string;
  frames: string[];
  duration: number;
  visualDescriptions: string[];
  analysisWarning?: string;
};
type AudioAnalysis = { has_voiceover: boolean; duration: number | null; quiet_spans: Array<{ start: number; end: number }> };
type ImageInputSupport = "yes" | "no" | "unknown";
type ProductionType = "cartoon" | "tutorial" | "story" | "advertisement";
type MotionAspectRatio = "16:9" | "9:16" | "1:1";
type CharacterReference = { id: string; name: string; dataUrl: string };
type HtmlMotionElement = {
  id: string;
  category: "خلفيات" | "عنوان" | "بطاقات" | "أشكال" | "شخصيات" | "انتقالات";
  name: string;
  description: string;
  html: string;
};

const HTML_MOTION_LIBRARY: HtmlMotionElement[] = [
  {
    id: "html-gradient-grid",
    category: "خلفيات",
    name: "شبكة تدرج أنيقة",
    description: "خلفية 16:9 مع شبكة خفيفة وتدرج سينمائي.",
    html: `<div id="motion-grid-bg" style="position:absolute;inset:0;background:radial-gradient(circle at 75% 20%,#6d5dfc55,transparent 28%),linear-gradient(135deg,#080c1a,#1a1640);overflow:hidden"><div id="grid-lines" style="position:absolute;inset:-20%;opacity:.22;background-image:linear-gradient(#ffffff22 1px,transparent 1px),linear-gradient(90deg,#ffffff22 1px,transparent 1px);background-size:64px 64px"></div></div>`,
  },
  {
    id: "html-title-center",
    category: "عنوان",
    name: "عنوان مركزي متدرج",
    description: "عنوان كبير وخط داعم مع بطانة سوداء شفافة.",
    html: `<div id="title-card" style="position:absolute;left:12%;right:12%;top:38%;text-align:center"><div id="title-kicker" style="font-size:24px;letter-spacing:.22em;color:#b9b2ff">TASKFLOW MOTION</div><h1 id="title-main" style="margin:12px 0;font-size:72px;line-height:1.05;color:#fff">عنوان المشهد</h1><p id="title-sub" style="font-size:28px;color:#d7d7e8">شرح قصير وواضح</p></div>`,
  },
  {
    id: "html-info-card",
    category: "بطاقات",
    name: "بطاقة معلومة زجاجية",
    description: "بطاقة زجاجية جاهزة لبيانات وخطوات داخل المشهد.",
    html: `<article id="glass-card" style="position:absolute;left:8%;top:20%;width:min(520px,38%);padding:28px;border:1px solid #ffffff33;border-radius:24px;background:#101524cc;box-shadow:0 24px 70px #0008;backdrop-filter:blur(16px);color:#fff"><small id="card-kicker" style="color:#9de2d5">الخطوة الأولى</small><h2 id="card-title" style="margin:10px 0 8px;font-size:38px">عنوان البطاقة</h2><p id="card-text" style="margin:0;color:#d8dbea;line-height:1.7">أضف وصفًا واضحًا ومباشرًا هنا.</p></article>`,
  },
  {
    id: "html-steps-row",
    category: "أشكال",
    name: "صف خطوات",
    description: "خطوة أو أكثر بمرور بصري متتابع.",
    html: `<div id="steps-row" style="position:absolute;left:8%;right:8%;bottom:12%;display:flex;gap:18px"><div id="step-1" style="flex:1;padding:18px;border-radius:16px;background:#77d8c6;color:#071711"><b>01</b><span style="display:block;margin-top:7px">ابدأ</span></div><div id="step-2" style="flex:1;padding:18px;border-radius:16px;background:#6e62dc;color:#fff"><b>02</b><span style="display:block;margin-top:7px">نفّذ</span></div><div id="step-3" style="flex:1;padding:18px;border-radius:16px;background:#ec6b99;color:#fff"><b>03</b><span style="display:block;margin-top:7px">أنجز</span></div></div>`,
  },
  {
    id: "html-character",
    category: "شخصيات",
    name: "شخصية توضيحية أصلية",
    description: "شخصية SVG قابلة للتحريك بلون وخطوط بسيطة.",
    html: `<div id="motion-character" style="position:absolute;right:12%;bottom:8%;width:260px;height:420px"><svg viewBox="0 0 260 420" width="260" height="420" aria-label="شخصية توضيحية"><circle cx="130" cy="82" r="48" fill="#f1c7a5"/><path d="M82 145 Q130 110 178 145 L198 300 Q130 334 62 300Z" fill="#8b7cf6"/><circle cx="112" cy="82" r="5" fill="#342843"/><circle cx="148" cy="82" r="5" fill="#342843"/><path d="M112 105 Q130 118 148 105" fill="none" stroke="#342843" stroke-width="5" stroke-linecap="round"/><path d="M76 300 L46 370M184 300 L214 370" stroke="#342843" stroke-width="18" stroke-linecap="round"/></svg></div>`,
  },
  {
    id: "html-slide-transition",
    category: "انتقالات",
    name: "شريط انتقال زمني",
    description: "شريط بداية ونهاية لاستخدامه كانتقال أو تقسيم مشهد.",
    html: `<div id="motion-transition" style="position:absolute;inset:0;overflow:hidden"><div id="transition-left" style="position:absolute;left:-10%;top:-20%;width:55%;height:140%;background:#7e6ff1;transform:skewX(-12deg)"></div><div id="transition-right" style="position:absolute;right:-10%;bottom:-20%;width:45%;height:140%;background:#ef76a7;transform:skewX(-12deg)"></div><strong id="transition-label" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font-size:56px;color:#fff">انتقال</strong></div>`,
  },
];

const CANVAS_DIMENSIONS: Record<MotionAspectRatio, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};

const PRODUCTION_PROMPTS: Record<ProductionType, string> = {
  cartoon: "Create a narrated cartoon with a clear character-led story, consistent original character designs guided by the supplied reference images, and scenes that can be edited separately.",
  tutorial: "Create a step-by-step educational lesson with a clear opening, visual chapters, deliberate demonstrations, and a concise recap.",
  story: "Create a visual story with a strong beginning, a meaningful change, and a resolved ending.",
  advertisement: "Create a concise product advertisement with a strong hook, clear benefit, proof, and a specific closing call to action.",
};
function isProductionType(value: string): value is ProductionType {
  return value === "cartoon" || value === "tutorial" || value === "story" || value === "advertisement";
}

function isMotionAspectRatio(value: string): value is MotionAspectRatio {
  return value === "16:9" || value === "9:16" || value === "1:1";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getImageRepairReport(value: unknown): ImageRepairReport | null {
  if (!isRecord(value) || !isRecord(value.image_report)) return null;
  const { repaired, missing } = value.image_report;
  if (!Array.isArray(repaired) || !Array.isArray(missing)) return null;
  return {
    repaired: repaired.filter((item): item is { title: string; license: string } =>
      isRecord(item) && typeof item.title === "string" && typeof item.license === "string"),
    missing: missing.filter((item): item is { source: string; reason?: string } =>
      isRecord(item) && typeof item.source === "string" &&
      (item.reason === undefined || typeof item.reason === "string")),
  };
}

function imageRepairNotice(report: ImageRepairReport | null, fallback: string): string {
  if (!report) return fallback;
  const repaired = report.repaired.length;
  const missing = report.missing.length;
  if (repaired && missing) return `أُصلحت ${repaired} صور من Wikimedia Commons، وتعذر العثور على ${missing} صور أخرى.`;
  if (repaired) return `أُصلحت ${repaired} صور مفقودة وحُفظت محليًا داخل مشروع OpenFilm.`;
  if (missing) return `تعذر إصلاح ${missing} صور. افتح سجل المشروع للتحقق من روابطها.`;
  return fallback;
}

function waitForVideoEvent(video: HTMLVideoElement, eventName: "loadedmetadata" | "seeked"): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("انتهت مهلة قراءة الفيديو المرجعي."));
    }, 15_000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener(eventName, onReady);
      video.removeEventListener("error", onError);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("تعذر قراءة الفيديو المرجعي."));
    };
    video.addEventListener(eventName, onReady, { once: true });
    video.addEventListener("error", onError, { once: true });
  });
}

function motionPlannerText(data: unknown): string {
  if (!isRecord(data)) return "";
  for (const key of ["reply", "message", "content", "output_text"]) {
    if (typeof data[key] === "string" && data[key].trim()) return data[key].trim();
  }
  if (Array.isArray(data.choices) && isRecord(data.choices[0])) {
    const choice = data.choices[0];
    if (isRecord(choice.message) && typeof choice.message.content === "string") return choice.message.content.trim();
    if (typeof choice.text === "string") return choice.text.trim();
  }
  return "";
}

function parseMotionPlannerQueries(text: string): string[] {
  const normalized = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const jsonCandidate = normalized.match(/\{[\s\S]*\}|\[[\s\S]*\]/)?.[0];
  if (jsonCandidate) {
    try {
      const parsed: unknown = JSON.parse(jsonCandidate);
      const values = Array.isArray(parsed)
        ? parsed
        : isRecord(parsed)
          ? Array.isArray(parsed.queries)
            ? parsed.queries
            : Array.isArray(parsed.search_queries)
              ? parsed.search_queries
              : Array.isArray(parsed.assets)
                ? parsed.assets.flatMap((asset) =>
                  isRecord(asset) ? [asset.query, asset.search_query, asset.name] : [],
                )
                : []
          : [];
      const queries = values.flatMap((value): string[] =>
        typeof value === "string" ? [value] :
          isRecord(value) && typeof value.query === "string" ? [value.query] : [],
      );
      if (queries.length) return [...new Set(queries.map((query) => query.trim().replace(/\s+/g, " ")).filter((query) => query.length >= 2 && query.length <= 40))].slice(0, 3);
    } catch {
      // Some providers wrap valid JSON in prose; plain-text query extraction below handles it.
    }
  }
  return [...new Set(normalized
    .split(/\r?\n|[,;|]/)
    .map((query) => query.replace(/^[\s\-*•\d.)"']+|["']+$/g, "").trim().replace(/\s+/g, " "))
    .filter((query) => query.length >= 2 && query.length <= 40))]
    .slice(0, 3);
}

function fallbackMotionIconQueries(brief: string): string[] {
  const concepts: Array<[RegExp, string]> = [
    [/(solar|sun|شمسي|الشمس|الشمسية)/i, "sun"],
    [/(solar panel|panel|ألواح|لوح شمسي|لوح الطاقة)/i, "solar panel"],
    [/(battery|بطارية|البطارية|بطاريات)/i, "battery"],
    [/(home|house|منزل|المنزل|بيت|البيت)/i, "house"],
    [/(electricity|electric|كهرباء|الكهرباء|طاقة|الطاقة)/i, "electricity"],
    [/(wind|رياح|الرياح)/i, "wind turbine"],
    [/(water|ماء|المياه|مياه)/i, "water"],
    [/(car|سيارة|السيارة)/i, "car"],
    [/(plant|نبات|نباتات|شجرة)/i, "plant"],
    [/(phone|هاتف|موبايل)/i, "smartphone"],
    [/(computer|حاسوب|كمبيوتر)/i, "computer"],
    [/(person|people|شخص|أشخاص|إنسان)/i, "person"],
  ];
  return concepts.filter(([pattern]) => pattern.test(brief)).map(([, query]) => query).slice(0, 3);
}

async function planMotionIconSearches(providerId: string, brief: string, productionType: ProductionType): Promise<string[]> {
  const response = await apiFetch(`${API_BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider_id: providerId,
      message: `Design brief: ${brief}\nProduction type: ${productionType}\n\nIdentify up to three concrete visual objects or concepts that would benefit from an open-source SVG icon during this design. Return short English search phrases that Iconify can match. Prefer specific scene subjects over generic decoration. Return [] when icons would not improve the design.`,
      system_prompt: "You are a motion-graphics designer planning visual assets. Return only a JSON object in this exact shape: {\"queries\":[\"short English query\"]}. Use at most 3 distinct queries, each 2-40 characters. Do not include markdown, explanations, or any other keys.",
      temperature: 0.1,
      max_tokens: 180,
    }),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = isRecord(data) && typeof data.detail === "string" ? data.detail : "";
    throw new Error(detail || `تعذر على مزوّد AI تخطيط البحث عن العناصر (HTTP ${response.status}).`);
  }
  const plannerText = motionPlannerText(data);
  return parseMotionPlannerQueries(plannerText);
}

async function extractVideoReference(file: File): Promise<VideoReference> {
  if (!file.type.startsWith("video/") || file.size > 250 * 1024 * 1024) {
    throw new Error("اختر فيديو مرجعيًا صالحًا لا يتجاوز حجمه 250 ميجابايت.");
  }
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "metadata";
  video.muted = true;
  try {
    const metadataReady = waitForVideoEvent(video, "loadedmetadata");
    video.src = url;
    video.load();
    await metadataReady;
    if (!Number.isFinite(video.duration) || video.duration <= 0 ||
      video.videoWidth <= 0 || video.videoHeight <= 0) {
      throw new Error("الفيديو المرجعي لا يحتوي على مسار صورة صالح.");
    }
    const scale = Math.min(1, 1280 / video.videoWidth, 720 / video.videoHeight);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("تعذر تجهيز لقطات الفيديو المرجعي.");

    const frames: string[] = [];
    for (const fraction of [0.12, 0.5, 0.88]) {
      const seeked = waitForVideoEvent(video, "seeked");
      video.currentTime = Math.min(video.duration - 0.01, Math.max(0, video.duration * fraction));
      await seeked;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(canvas.toDataURL("image/jpeg", 0.76));
    }
    return { fileName: file.name, frames, duration: video.duration, visualDescriptions: [] };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function analyzeFramesWithFlorence(frames: string[]): Promise<string[]> {
  const statusResponse = await apiFetch(`${API_BASE}/api/w2m/vision/status`);
  if (!statusResponse.ok) throw new Error("تعذّر معرفة حالة Florence-2 المحلي.");
  const status: unknown = await statusResponse.json();
  if (!isRecord(status) || status.installed !== true) return [];
  const descriptions: string[] = [];
  for (const [index, image] of frames.entries()) {
    const response = await apiFetch(`${API_BASE}/api/w2m/vision/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image, mode: "caption" }),
    });
    const result: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(result) || typeof result.caption !== "string" ||
      result.local_only !== true) {
      throw new Error(isRecord(result) && typeof result.detail === "string"
        ? result.detail
        : `تعذّر تحليل اللقطة ${index + 1} محليًا باستخدام Florence-2.`);
    }
    descriptions.push(`اللقطة ${index + 1}: ${result.caption.trim()}`);
  }
  return descriptions;
}

async function describeVideoReference(file: File): Promise<VideoReference> {
  const reference = await extractVideoReference(file);
  try {
    reference.visualDescriptions = await analyzeFramesWithFlorence(reference.frames);
  } catch (reason) {
    reference.analysisWarning = reason instanceof Error ? reason.message : "تعذّر تحليل لقطات الفيديو عبر Florence-2.";
  }
  return reference;
}

function starterProject(title: string, duration: number, width: number, height: number): OpenFilmProject {
  const safeTitle = title.trim().slice(0, 160) || "MOTION AI TASKFLOW";
  const sceneHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=${width},height=${height}">
<title>${safeTitle.replace(/[<>&"]/g, "")}</title>
<style>
*{box-sizing:border-box}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden}
body{display:grid;place-items:center;background:radial-gradient(ellipse at 70% 20%,#563f91,#111323 58%,#070910);color:#fff;font-family:Arial,sans-serif}
main{text-align:center}.mark{font-size:18px;letter-spacing:.28em;color:#c4b5fd}h1{font-size:64px;margin:18px}
</style></head><body><main id="intro"><span class="mark">MOTION AI TASKFLOW</span><h1>مشروعك يبدأ من هنا</h1></main>
<script>
const intro=document.getElementById("intro");
window.film={duration:${duration},width:${width},height:${height},frame(t){intro.style.opacity=String(Math.max(0,Math.min(1,t/.35)));}};
</script></body></html>`;
  const filmHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${width},height=${height}"><title>${safeTitle.replace(/[<>&"]/g, "")}</title>
<style>html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:#070910}iframe{display:block;width:${width}px;height:${height}px;border:0}</style></head>
<body><section><iframe id="shot-01" src="scene-01.html#t=0,${duration.toFixed(3)}"></iframe></section></body></html>`;
  return { title: safeTitle, width, height, duration, film_html: filmHtml, scenes: [{ file: "scene-01.html", duration, html: sceneHtml }] };
}

function projectPrompt(
  brief: string,
  current: OpenFilmProject | null,
  icons: MotionIcon[],
  voiceoverDuration?: number,
  audioAnalysis?: AudioAnalysis,
  videoReference?: VideoReference,
  characterDescriptions: string[] = [],
  attachReferenceImages = true,
  productionType: ProductionType = "cartoon",
  aspectRatio: MotionAspectRatio = "16:9",
  frameRate = 30,
  requestedDuration = 30,
  durationCustomized = false,
  htmlElements: HtmlMotionElement[] = [],
) {
  const iconList = icons.map((icon) => ({
    id: icon.id,
    title: icon.title,
    collection: icon.collection,
    author: icon.author,
    license: icon.license,
    licenseUrl: icon.licenseUrl,
    source: icon.sourceUrl,
    searchQuery: icon.searchQuery ?? "",
    svg: icon.svg,
  }));
  const targetDuration = audioAnalysis?.duration ?? voiceoverDuration ??
    (durationCustomized ? requestedDuration : current?.duration ?? requestedDuration);
  const targetSceneCount = targetDuration <= 30
    ? 3
    : targetDuration <= 50
      ? 4
      : targetDuration <= 120
        ? 5
        : 6;
  const { width, height } = CANVAS_DIMENSIONS[aspectRatio];
  const sceneDuration = targetDuration > 0 && targetSceneCount > 0
    ? (targetDuration / targetSceneCount)
    : 5;
  const common = `You are an OpenFilm motion-graphics editor. Return exactly this response format:
START
HTML film.html BEGIN
complete film.html HTML document
HTML film.html END
HTML scene-01.html BEGIN
complete scene-01.html HTML document
HTML scene-01.html END
repeat for scene-02.html through scene-${String(targetSceneCount).padStart(2, "0")}.html
END

STRICT RESPONSE RULES:
- Return no JSON, Markdown fence, title line, explanation, analysis, or extra marker before START or after END.
- Return every HTML block in full. Never return a patch or ellipsis.
- Use scene durations that sum to ${targetDuration.toFixed(3)} seconds. Suggested average: ${sceneDuration.toFixed(3)} seconds per scene.
- film.html must be a complete HTML document with one or more <section> tracks.
- In film.html, add one <iframe> per scene, for example: <iframe src="scene-01.html#t=0,${sceneDuration.toFixed(3)}"></iframe>. Use sequential local times and no overlapping scenes.
- film.html is only the OpenFilm edit: never put a <script> in it. Put all executable code in the separate scene pages.
- Do not add narration, sound, external scripts, CSS keyframes, timers, requestAnimationFrame or autoplay inside a scene. This envelope is only for START/HTML/END.

BRIEF:
${brief}

Production: ${productionType}. ${PRODUCTION_PROMPTS[productionType]}
Canvas: ${width}x${height}; aspect ratio ${aspectRatio}; target playback frame rate ${frameRate} fps.
Create exactly ${targetSceneCount} complete, separately editable scene pages named scene-01.html through scene-${String(targetSceneCount).padStart(2, "0")}.html.

SCENE HTML RULES:
- Each scene is a complete standalone HTML document with <!doctype html>, <head>, <meta charset="utf-8">, <style> and <body>.
- Set window.film={duration:${sceneDuration.toFixed(3)},width:${width},height:${height},frame(t){...}}. The duration is the scene duration, and t is the local scene time from 0 to that duration.
- Divide each scene into 3-5 visible time steps inside frame(t): opening, reveal, main action, supporting text/detail, and closing/transition.
- Assign window.film exactly once per scene. frame(t) must be deterministic and idempotent: the same t must draw exactly the same scene even after any other t was drawn first.
- On every frame(t) call, set every animated element's full state (opacity, transform, position, text, and visibility) directly from t, including before, between, and after its animation phases. Do not update only the element for the current phase.
- Never accumulate changes, read the current/computed style as an animation starting point, use +=/-=, timers, random values, transitions, CSS keyframes, or depend on a previous frame. Use explicit formulas such as opacity=Math.max(0,Math.min(1,(t-start)/duration)).
- The scene background and overall composition must already be visible at local time t=0; do not begin with a blank or black frame while every layer fades in.
- Use all DOM states directly from t. Every important element needs a descriptive id.
- Use original SVG/CSS/vector artwork, clear typography, strong composition, readable hierarchy and consistent character traits.
- Art direction quality gate: make every shot feel like a finished motion-design frame, not a wireframe or placeholder. Use a deliberate palette, layered background, foreground/midground separation, one clear focal subject, balanced negative space, precise alignment, and readable Arabic/English typography where the brief needs text. Build at least three substantial, subject-specific visual layers per scene. Avoid flat full-screen color with tiny isolated shapes, generic rectangles standing in for real objects, repeated layouts, and empty compositions.
- Give each scene a clear visual beginning, reveal, action, and resolved ending. Animate the focal artwork and supporting details with purposeful movement; keep the main subject large enough to read at the requested canvas size.
- Do not repeat the same scene composition. Vary shot scale and scene transitions.
- Do not draw captions or transcript text unless explicitly requested.
- If no selected icon fits, create an original CSS/SVG illustration instead of referencing external media.

ICON RULES:
- The supplied Iconify assets were researched automatically for this design, in addition to any assets selected by the user.
- Use one supplied asset for each listed searchQuery in the scene that communicates that concept. Do not ignore a relevant supplied asset or substitute a plain rectangle for it.
- Use Iconify icons only as inline SVG; never reference an external icon URL.
- Preserve the supplied icon path data and add data-iconify and data-license attributes to its <svg>. Give each root icon a valid viewBox and explicit numeric width and height attributes of at least 120 pixels; never leave an icon at the default 1em size.
- Add a short HTML comment beside each used icon with its collection, author, license, and source URL.
- Never invent remote image or icon URLs.

TIMELINE RULES:
- The film timeline must cover the complete ${targetDuration.toFixed(3)}-second duration with no gap or overlap.
- Scene durations must sum to ${targetDuration.toFixed(3)} seconds within 0.1 second.
- Use one section for the scene track unless separate media/sound tracks are required.

FAIL-SAFE:
- If a detail is uncertain, still return a complete valid START/HTML/END envelope.
- Never stop before END.
- Never output incomplete HTML blocks or prose inside HTML blocks.`;
  const iconContext = iconList.length
    ? `\n\nREQUIRED ICONIFY ASSETS — each searchQuery is a visual need discovered for this brief. Reuse an asset for every need that appears in the storyboard. Preserve its exact inline svg markup, add data-iconify="<exact id>" and data-license="<exact license>" on its root <svg>, and include the adjacent attribution comment. Never redraw a supplied real-world object as a placeholder rectangle when its matching SVG is provided:\n${iconList.map((icon) => `SEARCH NEED: ${icon.searchQuery}\nASSET: ${JSON.stringify(icon)}`).join("\n\n")}`
    : "";
  const referenceContext = videoReference
    ? `\n\nThe user's visual reference "${videoReference.fileName}" is ${videoReference.duration.toFixed(1)} seconds long. ${videoReference.visualDescriptions.length
      ? `Florence-2 analyzed these sampled frames locally: ${videoReference.visualDescriptions.join(" | ")}.`
      : ""} ${attachReferenceImages
      ? "Reference images may be attached alongside character images. Use them only for visual direction; create original scenes and do not reproduce the reference's subject, wording, screenshots, or exact layouts."
      : "The selected provider does not accept image input, so use only the local Florence-2 descriptions above; the sampled images and source video are not sent."}`
    : "";
  const characterContext = characterDescriptions.length
    ? `\n\nUser-provided character reference photos analyzed locally: ${characterDescriptions.join(" | ")}. Keep recurring character traits consistent from scene to scene; create original editable artwork inspired by these descriptions.`
    : "";
  const audioContext = audioAnalysis?.has_voiceover
    ? `\n\nLocal voiceover timing analysis: audio duration ${audioAnalysis.duration?.toFixed(2) ?? voiceoverDuration?.toFixed(2) ?? "unknown"} seconds. Detected low-volume intervals (seconds): ${JSON.stringify(audioAnalysis.quiet_spans)}. The audio itself is not included in this AI request. Use the supplied intervals as concrete editing cues: place a scene transition, visual hold, or clear beat near meaningful pauses without cutting off narration; group adjacent pauses instead of making awkward rapid cuts. These are acoustic silence estimates, not speech recognition; background music can mask spoken pauses. Preserve the full audio duration exactly.`
    : "";
  const htmlLibraryContext = htmlElements.length
    ? `\n\nPRIMARY HTML MOTION-LIBRARY ELEMENTS — copy structure and ids where relevant:\n${htmlElements.map((element) => `<!-- ${element.category}: ${element.name} -->\n${element.html}`).join("\n\n")}`
    : "";
  const libraryRule = htmlElements.length
    ? "\n\nLIBRARY PRIORITY: selected HTML elements and Iconify SVGs are the primary visual components. Prefer original inline HTML/CSS/SVG over external media."
    : "\n\nLIBRARY RULE: use selected Iconify SVGs where appropriate; otherwise prefer original inline HTML/CSS/SVG. Do not fetch or link external media.";
  const instructions = `${common}${iconContext}${referenceContext}${characterContext}${audioContext}${htmlLibraryContext}${libraryRule}`;
  if (!current) return `${instructions}\n\nThis is a new project. Design it from scratch with a coherent visual story and useful separate OpenFilm shots.`;
  return `${instructions}\n\nThis is an EDIT of the project already open in OpenFilm. Apply the requested change to the actual existing project. Preserve unrelated scenes, content, timings, scene filenames, track order, clip IDs, and any audio tracks. Return only START, matching HTML BEGIN/END blocks, and END.\n\nCurrent OpenFilm project envelope:\n${formatW2MProject(current)}`;
}

async function fetchProject(projectId: string): Promise<OpenFilmProject> {
  const response = await apiFetch(`${API_BASE}/api/motion/editor-project/${encodeURIComponent(projectId)}`);
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(isRecord(data) && typeof data.detail === "string" ? data.detail : "تعذر قراءة مشروع OpenFilm الحالي.");
  }
  return validateProject(data);
}

async function searchMotionIcons(query: string, limit = 12): Promise<MotionIcon[]> {
  const response = await apiFetch(`${API_BASE}/api/motion/icons/search?query=${encodeURIComponent(query)}&limit=${limit}`);
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = isRecord(data) && typeof data.detail === "string" ? data.detail : "";
    if (response.status === 401) {
      throw new Error("انتهت جلسة الدخول أو أن خادم API لم يُحدّث. أعد تسجيل الدخول أو أعد تشغيل TaskFlow.");
    }
    throw new Error(detail
      ? `تعذر البحث في Iconify (HTTP ${response.status}): ${detail}`
      : `تعذر البحث في مكتبة Iconify (HTTP ${response.status}).`);
  }
  if (!isRecord(data) || !Array.isArray(data.results)) {
    throw new Error("استجابة مكتبة Iconify غير صالحة؛ أعد تشغيل خادم TaskFlow ثم حاول مجددًا.");
  }
  return data.results.flatMap((item): MotionIcon[] => {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.title !== "string" ||
      typeof item.collection !== "string" || typeof item.author !== "string" ||
      typeof item.license !== "string" || typeof item.licenseUrl !== "string" ||
      typeof item.sourceUrl !== "string" || typeof item.svg !== "string") return [];
    return [{
      id: item.id,
      title: item.title,
      collection: item.collection,
      author: item.author,
      license: item.license,
      licenseUrl: item.licenseUrl,
      sourceUrl: item.sourceUrl,
      svg: item.svg,
    }];
  });
}

function motionIconUsageDiagnostics(project: OpenFilmProject, icons: MotionIcon[]): string[] {
  const requirements = new Map<string, Set<string>>();
  for (const icon of icons) {
    if (!icon.searchQuery) continue;
    const ids = requirements.get(icon.searchQuery) ?? new Set<string>();
    ids.add(icon.id);
    requirements.set(icon.searchQuery, ids);
  }
  if (!requirements.size) return [];

  const sceneMarkup = project.scenes.map((scene) => scene.html).join("\n");
  const used = new Set<string>();
  const undersized = new Set<string>();
  const missingViewBox = new Set<string>();
  const dimension = (tag: string, name: "width" | "height"): number => {
    const attribute = tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, "i"))?.[2];
    const styled = tag.match(/\bstyle\s*=\s*(["'])(.*?)\1/i)?.[2]
      .match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i"))?.[1];
    const value = attribute ?? styled;
    if (!value) return 0;
    const numeric = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(value.trim());
    return numeric ? Number(numeric[1]) : 0;
  };
  for (const match of sceneMarkup.matchAll(/<svg\b[^>]*>/gi)) {
    const id = match[0].match(/\bdata-iconify\s*=\s*(["'])(.*?)\1/i)?.[2];
    const license = match[0].match(/\bdata-license\s*=\s*(["'])(.*?)\1/i)?.[2];
    if (!id || !license) continue;
    if (!/\bviewBox\s*=/i.test(match[0])) {
      missingViewBox.add(id);
      continue;
    }
    if (dimension(match[0], "width") < 120 || dimension(match[0], "height") < 120) {
      undersized.add(id);
      continue;
    }
    used.add(id);
  }

  const missing = [...requirements]
    .filter(([, ids]) => ![...ids].some((id) => used.has(id)))
    .map(([query]) => query);
  const diagnostics = missing.length
    ? [`Iconify assets were found but not visibly used for these planned visual needs: ${missing.join(", ")}. Add the exact supplied SVG to the matching scene, set numeric width and height attributes of at least 120 pixels, and preserve its data-iconify and data-license attributes plus attribution. Do not replace it with a colored rectangle.`]
    : [];
  if (undersized.size) {
    const unusable = [...undersized].filter((id) => !used.has(id));
    if (unusable.length) {
      diagnostics.push(`These Iconify SVGs are too small or have no explicit render size: ${unusable.join(", ")}. Set width and height attributes in pixels, each at least 120, so the artwork is visible at full canvas size.`);
    }
  }
  if (missingViewBox.size) {
    const unusable = [...missingViewBox].filter((id) => !used.has(id));
    if (unusable.length) {
      diagnostics.push(`These Iconify SVGs are missing their viewBox and cannot scale reliably: ${unusable.join(", ")}. Preserve the supplied viewBox on each SVG root.`);
    }
  }
  return diagnostics;
}

export default function MotionGraphicsStudio({
  initialPrompt = "",
  onOpenTfCode,
}: {
  initialPrompt?: string;
  onOpenTfCode?: () => void;
}) {
  const language = useLanguage();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerId, setProviderId] = useState("");
  const [topic, setTopic] = useState(() => {
    const queuedPrompt = sessionStorage.getItem("taskflow-motion-initial-prompt-v1");
    if (queuedPrompt) {
      sessionStorage.removeItem("taskflow-motion-initial-prompt-v1");
      return queuedPrompt;
    }
    return initialPrompt;
  });
  const [productionType, setProductionType] = useState<ProductionType>("cartoon");
  const [aspectRatio, setAspectRatio] = useState<MotionAspectRatio>("16:9");
  const [frameRate, setFrameRate] = useState(30);
  const [requestedDuration, setRequestedDuration] = useState(30);
  const [durationCustomized, setDurationCustomized] = useState(false);
  const [characterReferences, setCharacterReferences] = useState<CharacterReference[]>([]);
  const [designEditPrompt, setDesignEditPrompt] = useState("");
  const [project, setProject] = useState<OpenFilmProject | null>(null);
  const [projectId, setProjectId] = useState("");
  const [savedProject, setSavedProject] = useState<SavedProject | null>(null);
  const [editorUrl, setEditorUrl] = useState("");
  const [editorMode, setEditorMode] = useState<"inside" | "outside">("inside");
  const [voiceover, setVoiceover] = useState<Voiceover | null>(null);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const [videoReference, setVideoReference] = useState<VideoReference | null>(null);
  const [processingVideoReference, setProcessingVideoReference] = useState(false);
  const [providerImageSupportByModel, setProviderImageSupportByModel] = useState<Record<string, ImageInputSupport>>({});
  const [iconQuery, setIconQuery] = useState("");
  const [iconAssets, setIconAssets] = useState<MotionIcon[]>([]);
  const [selectedIcons, setSelectedIcons] = useState<MotionIcon[]>([]);
  const [selectedHtmlElements, setSelectedHtmlElements] = useState<HtmlMotionElement[]>([]);
  const [htmlLibraryQuery, setHtmlLibraryQuery] = useState("");
  const [aiResponses, setAiResponses] = useState<AiResponseLog[]>([]);
  const [combinedReply, setCombinedReply] = useState("");
  const [pendingContinuation, setPendingContinuation] = useState<PendingContinuation | null>(null);
  const [generating, setGenerating] = useState(false);
  const [openingEditor, setOpeningEditor] = useState(false);
  const [repairingImages, setRepairingImages] = useState(false);
  const [searchingIcons, setSearchingIcons] = useState(false);

  function toggleMotionIcon(icon: MotionIcon) {
    setSelectedIcons((current) => {
      const exists = current.some((item) => item.id === icon.id);
      return exists
        ? current.filter((item) => item.id !== icon.id)
        : [...current, icon].slice(0, 12);
    });
  }

  function toggleHtmlMotionElement(element: HtmlMotionElement) {
    setSelectedHtmlElements((current) => {
      const exists = current.some((item) => item.id === element.id);
      return exists
        ? current.filter((item) => item.id !== element.id)
        : [...current, element].slice(0, 12);
    });
  }
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const selectedProvider = providers.find((item) => item.id === providerId);
  const providerImageSupportKey = selectedProvider ? `${selectedProvider.id}:${selectedProvider.model}` : "";
  const providerImageSupport = providerImageSupportByModel[providerImageSupportKey] ?? "unknown";

  useEffect(() => {
    let active = true;
    apiFetch(`${API_BASE}/api/providers`).then(async (response) => {
      if (!response.ok) throw new Error("تعذر تحميل مزوّدي الذكاء الاصطناعي.");
      return await response.json() as Provider[];
    }).then((items) => {
      if (!active) return;
      setProviders(items);
      setProviderId(items.find((item) => item.is_default)?.id ?? items[0]?.id ?? "");
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "تعذر تحميل مزوّدي الذكاء الاصطناعي.");
    });
    apiFetch(`${API_BASE}/api/motion/latest-project`).then(async (response) => {
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("تعذر العثور على آخر مشروع OpenFilm محفوظ.");
      const value: unknown = await response.json();
      return isRecord(value) && typeof value.project_id === "string" && typeof value.title === "string"
        ? { project_id: value.project_id, title: value.title }
        : null;
    }).then((value) => {
      if (active && value) setSavedProject(value);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "تعذر العثور على مشروع OpenFilm محفوظ.");
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const provider = providers.find((item) => item.id === providerId);
    if (!provider) return;
    let active = true;
    apiFetch(`${API_BASE}/api/providers/${encodeURIComponent(provider.id)}/models`)
      .then(async (response) => {
        if (!response.ok) throw new Error("تعذّر قراءة إمكانات الصور لدى المزوّد.");
        return await response.json() as unknown;
      })
      .then((value) => {
        if (!active || !isRecord(value) || !isRecord(value.image_capabilities)) return;
        const capability = value.image_capabilities[provider.model];
        if (capability === "yes" || capability === "no" || capability === "unknown") {
          setProviderImageSupportByModel((current) => ({
            ...current,
            [`${provider.id}:${provider.model}`]: capability,
          }));
        }
      })
      .catch((reason: unknown) => {
        if (active) {
          setNotice(reason instanceof Error
            ? `تعذّر التحقق من دعم الصور لدى المزوّد؛ ستُرسل إليه اللقطات إن قبلها. ${reason.message}`
            : "تعذّر التحقق من دعم الصور لدى المزوّد؛ ستُرسل إليه اللقطات إن قبلها.");
        }
      });
    return () => { active = false; };
  }, [providerId, providers]);

  useEffect(() => () => {
    if (voiceover) URL.revokeObjectURL(voiceover.url);
  }, [voiceover]);

  useEffect(() => () => {
    recorderRef.current?.stop();
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  async function addCharacterReferences(files?: FileList | null) {
    if (!files?.length) return;
    try {
      if (characterReferences.length + files.length > 3) {
        throw new Error("يمكن إضافة 3 صور للشخصيات كحد أقصى.");
      }
      const additions: CharacterReference[] = [];
      for (const file of Array.from(files)) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
          throw new Error("صور الشخصيات المدعومة: JPEG وPNG وWebP.");
        }
        if (file.size > 4 * 1024 * 1024) throw new Error("حجم صورة الشخصية يجب ألا يتجاوز 4 ميغابايت.");
        const bitmap = await createImageBitmap(file);
        const scale = Math.min(1, 1280 / bitmap.width, 1280 / bitmap.height);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          bitmap.close();
          throw new Error("تعذّر تجهيز صورة الشخصية.");
        }
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
        additions.push({ id: crypto.randomUUID(), name: file.name, dataUrl });
      }
      setCharacterReferences((current) => [...current, ...additions]);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّرت إضافة صور الشخصيات.");
    }
  }

  async function startVoiceRecording() {
    if (recordingVoice) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("تسجيل الصوت غير مدعوم في هذا المتصفح؛ ارفع ملفًا صوتيًا بدلًا منه.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream);
      voiceStreamRef.current = stream;
      recorderRef.current = recorder;
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) chunks.push(event.data);
      });
      recorder.addEventListener("stop", () => {
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        const extension = blob.type.includes("ogg") ? ".ogg" : ".webm";
        const file = new File([blob], `voiceover-recording${extension}`, { type: blob.type });
        void loadVoiceover(file).finally(() => {
          stream.getTracks().forEach((track) => track.stop());
          if (voiceStreamRef.current === stream) voiceStreamRef.current = null;
          if (recorderRef.current === recorder) recorderRef.current = null;
          setRecordingVoice(false);
        });
      }, { once: true });
      recorder.start();
      setRecordingVoice(true);
      setError("");
      setNotice("التسجيل بدأ؛ اضغط إيقاف عندما تنتهي.");
    } catch (reason) {
      voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
      voiceStreamRef.current = null;
      setError(reason instanceof Error ? reason.message : "تعذّر بدء تسجيل الصوت.");
    }
  }

  function stopVoiceRecording() {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  async function saveOpenFilmProject(id: string, nextProject: OpenFilmProject, audio?: File) {
    const form = new FormData();
    form.append("project_id", id);
    form.append("project_json", JSON.stringify(nextProject));
    if (audio) form.append("audio", audio, audio.name);
    const response = await apiFetch(`${API_BASE}/api/motion/update-editor`, { method: "POST", body: form });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(isRecord(data) && typeof data.detail === "string" ? data.detail : "تعذر تحديث المشروع المفتوح في OpenFilm.");
    }
    return getImageRepairReport(data);
  }

  async function openNewProject(duration: number) {
    const { width, height } = CANVAS_DIMENSIONS[aspectRatio];
    const initial = starterProject(topic.trim() || "MOTION AI TASKFLOW", duration, width, height);
    let newTab: Window | null = null;
    if (editorMode === "outside") newTab = window.open("about:blank", "_blank");
    const form = new FormData();
    form.append("project_json", JSON.stringify(initial));
    if (voiceover) form.append("audio", voiceover.file, voiceover.file.name);
    const response = await apiFetch(`${API_BASE}/api/motion/open-editor`, { method: "POST", body: form });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(data) || typeof data.project_id !== "string" || typeof data.url !== "string") {
      if (newTab && !newTab.closed) newTab.close();
      throw new Error(isRecord(data) && typeof data.detail === "string" ? data.detail : "تعذر بدء مشروع OpenFilm.");
    }
    const url = new URL(data.url);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", window.location.hostname].includes(url.hostname)) {
      if (newTab && !newTab.closed) newTab.close();
      throw new Error("رابط OpenFilm غير آمن؛ يجب أن يعمل محليًا.");
    }
    setProjectId(data.project_id);
    setProject(initial);
    setEditorUrl(url.href);
    setNotice(imageRepairNotice(getImageRepairReport(data), "تم فتح مشروع OpenFilm المحلي."));
    if (editorMode === "outside" && newTab && !newTab.closed) {
      newTab.location.replace(url.href);
      newTab.opener = null;
    } else if (newTab && !newTab.closed) {
      newTab.close();
    }
    return { projectId: data.project_id, project: initial };
  }

  async function openSavedProject() {
    if (!savedProject) return;
    const response = await apiFetch(`${API_BASE}/api/motion/open-saved/${encodeURIComponent(savedProject.project_id)}`, { method: "POST" });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(data) || typeof data.project_id !== "string" || typeof data.url !== "string") {
      throw new Error(isRecord(data) && typeof data.detail === "string" ? data.detail : "تعذر فتح آخر مشروع OpenFilm محفوظ.");
    }
    const url = new URL(data.url);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", window.location.hostname].includes(url.hostname)) {
      throw new Error("رابط OpenFilm غير آمن؛ يجب أن يعمل محليًا.");
    }
    const restoredProject = await fetchProject(data.project_id);
    setProjectId(data.project_id);
    setProject(restoredProject);
    setEditorUrl(url.href);
    setNotice(imageRepairNotice(getImageRepairReport(data), "تمت استعادة آخر مشروع OpenFilm محفوظ."));
  }

  async function loadVoiceover(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("audio/")) {
      setError("اختر ملفًا صوتيًا مثل MP3 أو WAV.");
      return;
    }
    const url = URL.createObjectURL(file);
    const audio = new Audio(url);
    try {
      const duration = await new Promise<number>((resolve, reject) => {
        audio.onloadedmetadata = () => resolve(audio.duration);
        audio.onerror = () => reject(new Error("تعذر قراءة مدة الملف الصوتي."));
      });
      if (!Number.isFinite(duration) || duration <= 0) throw new Error("مدة الملف الصوتي غير صالحة.");
      const next = { file, url, duration };
      if (projectId) {
        const latestProject = await fetchProject(projectId);
        await saveOpenFilmProject(projectId, latestProject, file);
        setProject(latestProject);
      }
      setVoiceover(next);
      setNotice(projectId ? "أُرفق الفويس أوفر بمسار الصوت في OpenFilm." : "سيُرفق الفويس أوفر بمسار صوت OpenFilm عند إنشاء المشروع.");
      setError("");
    } catch (reason) {
      URL.revokeObjectURL(url);
      setError(reason instanceof Error ? reason.message : "تعذر تحميل الفويس أوفر.");
    }
  }

  async function loadVideoReference(file?: File) {
    setVideoReference(null);
    if (!file) return;
    setProcessingVideoReference(true);
    setError("");
    try {
      const reference = await describeVideoReference(file);
      setVideoReference(reference);
      setNotice(reference.visualDescriptions.length
        ? "حلّل Florence-2 اللقطات محليًا. لا يُرفع الفيديو؛ تُرسل الصور الثابتة للمزوّد فقط إذا كان يدعم الصور."
        : reference.analysisWarning
          ? `استُخرجت اللقطات محليًا، لكن تعذّر تحليلها بـ Florence-2: ${reference.analysisWarning}`
          : "استُخرجت 3 لقطات محليًا. لم يُنزّل Florence-2 بعد؛ الفيديو نفسه لا يُرفع.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تجهيز الفيديو المرجعي.");
    } finally {
      setProcessingVideoReference(false);
    }
  }

  async function analyzeVoiceover(project: string): Promise<AudioAnalysis> {
    const response = await apiFetch(`${API_BASE}/api/motion/audio-analysis/${encodeURIComponent(project)}`);
    const data: unknown = await response.json().catch(() => null);
    const duration = isRecord(data) ? data.duration : undefined;
    const quietSpans = isRecord(data) ? data.quiet_spans : undefined;
    const audioDuration = duration === null
      ? null
      : typeof duration === "number" && Number.isFinite(duration) ? duration : undefined;
    if (!response.ok || !isRecord(data) || typeof data.has_voiceover !== "boolean" ||
      !Array.isArray(quietSpans) || audioDuration === undefined) {
      throw new Error(isRecord(data) && typeof data.detail === "string"
        ? data.detail
        : "تعذر تحليل توقيت الفويس أوفر محليًا.");
    }
    return {
      has_voiceover: data.has_voiceover,
      duration: audioDuration,
      quiet_spans: quietSpans.filter((span): span is { start: number; end: number } =>
        isRecord(span) && typeof span.start === "number" && Number.isFinite(span.start) &&
        typeof span.end === "number" && Number.isFinite(span.end) && span.end > span.start),
    };
  }

  async function searchIcons() {
    const query = iconQuery.trim();
    if (query.length < 2 || searchingIcons) return;
    setSearchingIcons(true);
    setError("");
    try {
      const assets = await searchMotionIcons(query);
      setIconAssets(assets);
      if (!assets.length) setNotice("لم يُعثر على أيقونات مطابقة في Iconify؛ جرّب عبارة بحث أخرى.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر البحث في مكتبة Iconify المفتوحة.");
    } finally {
      setSearchingIcons(false);
    }
  }

  async function openExistingProject() {
    if (openingEditor) return;
    setOpeningEditor(true);
    setError("");
    try {
      if (!projectId) {
        if (savedProject) await openSavedProject();
        else await openNewProject(voiceover?.duration ?? requestedDuration);
      } else if (editorMode === "outside") {
        const tab = window.open(editorUrl, "_blank");
        if (tab) tab.opener = null;
        else setNotice("اسمح بالنوافذ المنبثقة لفتح OpenFilm في تبويب مستقل.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر فتح OpenFilm.");
    } finally {
      setOpeningEditor(false);
    }
  }

  async function repairMissingImages() {
    if (!projectId || repairingImages) return;
    setRepairingImages(true);
    setError("");
    setNotice("يفحص OpenFilm الصور المفقودة ويبحث عن بدائل مرخّصة...");
    try {
      const response = await apiFetch(`${API_BASE}/api/motion/repair-images/${encodeURIComponent(projectId)}`, { method: "POST" });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(isRecord(data) && typeof data.detail === "string" ? data.detail : "تعذر إصلاح صور مشروع OpenFilm.");
      }
      const report = getImageRepairReport(data);
      setNotice(imageRepairNotice(report, "تم فحص صور المشروع؛ يعرض OpenFilm الآن الملفات المحدّثة."));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر إصلاح صور مشروع OpenFilm.");
      setNotice("");
    } finally {
      setRepairingImages(false);
    }
  }

  async function generate(editInstruction?: string, continuation?: PendingContinuation) {
    const brief = editInstruction?.trim() || topic.trim();
    if ((!continuation && !providerId) || (!continuation && !brief) || generating) return;
    setGenerating(true);
    setError("");
    setNotice("");
    if (!continuation) {
      setAiResponses([]);
      setCombinedReply("");
      setPendingContinuation(null);
    } else if (continuation.repairPrompt && !continuation.repairing) {
      setCombinedReply("");
    }

    let attempt = continuation?.attempt ?? 0;
    let fullReply = continuation?.repairPrompt && !continuation.repairing ? "" : continuation?.reply ?? "";
    let attemptReply = "";
    let locallyRepairable = false;
    let automaticRepairCount = 0;
    const requestProviderId = continuation?.providerId ?? providerId;
    let activeProjectId = projectId;
    let message = continuation?.repairPrompt ?? continuation?.message ?? "";
    let repairPrompt = continuation?.repairPrompt;
    let compileFailure: string | null = null;
    let assetResearchSummary = "";
    const attachReferenceImages = providerImageSupport !== "no";
    let characterDescriptions: string[] = [];
    let iconsForPrompt = selectedIcons;
    let requestImages = continuation?.images ?? (attachReferenceImages
      ? [...characterReferences.map((reference) => reference.dataUrl), ...(videoReference?.frames ?? [])].slice(0, 3)
      : []);
    const updateLog = (number: number, patch: Partial<AiResponseLog>) => {
      setAiResponses((current) => current.map((entry) => entry.attempt === number ? { ...entry, ...patch } : entry));
    };

    if (continuation?.repairPrompt && !continuation.repairing) {
      try {
        parseW2MProject(continuation.reply);
        fullReply = continuation.reply;
        locallyRepairable = true;
      } catch {
        // Keep the compiler-guided provider repair for programs that remain invalid.
      }
    }
    try {
      setProgress("يفتح مشروع OpenFilm الحقيقي ويقرأ نسخته الحالية...");
      if (characterReferences.length && !attachReferenceImages) {
        characterDescriptions = await analyzeFramesWithFlorence(characterReferences.map((reference) => reference.dataUrl));
        if (!characterDescriptions.length) {
          throw new Error("المزوّد لا يدعم الصور، ولم يُحلّل Florence-2 صور الشخصيات. ثبّت النموذج المحلي ثم أعد المحاولة.");
        }
      }
      if (videoReference && !attachReferenceImages && !videoReference.visualDescriptions.length) {
        throw new Error("هذا المزوّد لا يدعم الصور، كما أن Florence-2 المحلي لم يُحلّل الفيديو. نزّل نموذج Florence-2 من استوديو التصميم ثم أعد إرفاق الفيديو.");
      }
      if (!activeProjectId) {
        const opened = await openNewProject(voiceover?.duration ?? requestedDuration);
        activeProjectId = opened.projectId;
      }
      const requestProject = await fetchProject(activeProjectId);
      setProject(requestProject);
      setProgress("يحلل مستوى صوت الفويس أوفر محليًا لتحديد الفواصل الهادئة...");
      const audioAnalysis = await analyzeVoiceover(activeProjectId);
      if (!continuation) {
        setProgress("يفكر الذكاء الاصطناعي في العناصر المناسبة ثم يبحث عنها تلقائيًا في مكتبة الأيقونات...");
        let plannerFallback = false;
        let queries: string[] = [];
        try {
          queries = await planMotionIconSearches(requestProviderId, editInstruction?.trim() || topic.trim(), productionType);
        } catch (reason) {
          plannerFallback = true;
          console.warn("Motion asset planner failed; falling back to brief-based Iconify searches.", reason);
        }
        if (!queries.length) {
          plannerFallback = true;
          queries = fallbackMotionIconQueries(editInstruction?.trim() || topic.trim());
        }
        if (queries.length) {
          const results = await Promise.allSettled(queries.map((query) => searchMotionIcons(query, 4)));
          const found = results.flatMap((result, index) => result.status === "fulfilled"
            ? result.value.slice(0, 2).map((icon) => ({ ...icon, searchQuery: queries[index] }))
            : []);
          const uniqueIcons = [...new Map(found.map((icon) => [icon.id, icon])).values()];
          iconsForPrompt = [...new Map(
            [...selectedIcons, ...uniqueIcons].map((icon) => [icon.id, icon]),
          ).values()].slice(0, 12);
          const failedQueries = results.flatMap((result, index) => result.status === "rejected" ? [queries[index]] : []);
          assetResearchSummary = uniqueIcons.length
            ? `بحث الذكاء الاصطناعي تلقائيًا عن ${queries.join("، ")} ووجد ${uniqueIcons.length} أيقونة؛ سيختار المناسب منها.`
            : `لم يُعثر على أيقونات مناسبة لـ${queries.join("، ")}؛ سيستخدم الذكاء الاصطناعي رسومات HTML وSVG أصلية.`;
          if (plannerFallback) {
            assetResearchSummary = `تم البحث تلقائيًا عن عناصر ${queries.join("، ")} المستنتجة من وصفك${uniqueIcons.length ? ` وإضافة ${uniqueIcons.length} أيقونة للاختيار أثناء التصميم` : ""}.`;
          }
          if (failedQueries.length) {
            assetResearchSummary += ` تعذر البحث عن: ${failedQueries.join("، ")}.`;
          }
        } else {
          assetResearchSummary = plannerFallback
            ? "تعذر إعداد كلمات بحث تلقائية مناسبة من وصف التصميم؛ يمكن للذكاء الاصطناعي متابعة العمل بعناصر HTML وSVG أصلية."
            : "راجع الذكاء الاصطناعي التصميم ولم يجد حاجة لأيقونات خارجية؛ سيعتمد على عناصر HTML وSVG الأصلية.";
        }
      }
      message = continuation?.repairPrompt ?? continuation?.message ?? projectPrompt(
        editInstruction?.trim() || topic.trim(),
        project ? requestProject : null,
        iconsForPrompt,
        voiceover?.duration,
        audioAnalysis,
        videoReference ?? undefined,
        characterDescriptions,
        requestImages.length > 0,
        productionType,
        aspectRatio,
        frameRate,
        requestedDuration,
        durationCustomized,
        selectedHtmlElements,
      );
      const originalInstructions = message;
      if (!continuation) fullReply = "";

      while (!locallyRepairable) {
        compileFailure = null;
        attempt += 1;
        attemptReply = "";
        setAiResponses((current) => [...current, { attempt, status: "يحرر صفحات OpenFilm...", reply: "" }]);
        const prompt = fullReply
          ? `Continue this exact START/HTML/END document from its last character. Return only the missing suffix; do not repeat START or existing HTML blocks. Finish every HTML block and end with END.\n\n${fullReply}`
          : message;
        setProgress(attempt === 1
          ? repairPrompt ? "الذكاء الاصطناعي يصلح أخطاء بنية START/HTML/END وفق التشخيص..." : "الذكاء الاصطناعي يبني صفحات المشاهد الأصلية داخل مشروع OpenFilm..."
          : repairPrompt ? "الذكاء الاصطناعي يكمل إصلاح HTML والTimeline..." : "الذكاء الاصطناعي يكمل حزمة المشروع من موضع التوقف...");
        const controller = new AbortController();
        const sendPrompt = (messageText: string, images: string[]) => apiFetch(`${API_BASE}/api/chat/stream`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            provider_id: requestProviderId,
            message: messageText,
            images,
            system_prompt: `You are a senior motion-graphics director and OpenFilm project editor. Return only START, matching HTML BEGIN/END blocks, and END; never output metadata commands. ${requestImages.length
              ? "Study attached reference frames as visual direction, not content to copy."
              : "Use any local Florence-2 frame descriptions in the message as visual direction."} Syntax is strict: START must be the first line, then HTML film.html BEGIN and one complete film.html document, then HTML film.html END, then HTML scene-01.html BEGIN and one complete scene document, repeat for all scenes, then END. Never add metadata commands, JSON, prose, code fences or text outside HTML blocks. The scene count and total duration may be inferred from the HTML pages and local timeline; do not invent extra scenes or break the 0.1-second duration tolerance. OpenFilm film.html is a script-free edit containing only track sections and clip elements; all executable animation belongs in scene pages. Every scene must have its full-size background visible at t=0, an immediately legible focal subject and title, distinct subject-specific art direction, and multiple substantive layers rather than a gradient plus tiny shapes. Put supplied Iconify assets in the scene that needs them, with exact path data, data-iconify, data-license, a valid viewBox, and explicit width and height attributes of at least 120 pixels. Use window.film.frame(t) for deterministic animation: each call must set every changing state from t alone, so the same time always renders the same complete frame in any seek order. Never use CSS keyframes, transitions, timers, autoplay, accumulated state or random values. If asked to repair compiler diagnostics, fix the complete envelope and return the entire START/HTML/END response, not a patch or explanation.`,
            temperature: 0.7,
            max_tokens: 12000,
          }),
        });
        let response = await sendPrompt(prompt, requestImages);
        if (!response.ok && requestImages.length &&
          [400, 415, 422].includes(response.status)) {
          const firstFailure = await response.text();
          try {
            if (!characterDescriptions.length && characterReferences.length) {
              characterDescriptions = await analyzeFramesWithFlorence(characterReferences.map((reference) => reference.dataUrl));
            }
            const localDescriptions = [
              ...(videoReference?.visualDescriptions ?? []),
              ...characterDescriptions,
            ];
            if (localDescriptions.length) {
              const fallbackContext = `The provider rejected image input. Use only these locally generated Florence-2 descriptions; no image data is attached:\n${localDescriptions.join("\n")}`;
              requestImages = [];
              message = `${message}\n\n${fallbackContext}`;
              setNotice("لم يقبل المزوّد الصور؛ أُعيد الطلب باستخدام أوصاف Florence-2 المحلية فقط.");
              response = await sendPrompt(`${prompt}\n\n${fallbackContext}`, requestImages);
              if (!response.ok || !response.body) {
                const detail = await response.text();
                throw new Error(`تعذر الاتصال بمزوّد AI (${response.status}): ${detail.slice(0, 500)}. الرد الأول: ${firstFailure.slice(0, 240)}`);
              }
            }
          } catch (reason) {
            if (requestImages.length) throw reason;
          }
        }
        if (!response.ok || !response.body) {
          const detail = await response.text();
          throw new Error(`تعذر الاتصال بمزوّد AI (${response.status}): ${detail.slice(0, 500)}`);
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let doneEvent = false;
        let timedOut = false;
        let finishReason = "";
        while (!doneEvent) {
          let timeout = 0;
          let next: { kind: "read"; result: ReadableStreamReadResult<Uint8Array> } | { kind: "idle" };
          try {
            next = await Promise.race([
              reader.read().then((result) => ({ kind: "read" as const, result })),
              new Promise<{ kind: "idle" }>((resolve) => {
                timeout = window.setTimeout(() => resolve({ kind: "idle" }), AI_IDLE_TIMEOUT_MS);
              }),
            ]);
          } finally {
            window.clearTimeout(timeout);
          }
          if (next.kind === "idle") {
            timedOut = true;
            await reader.cancel();
            controller.abort();
            break;
          }
          const { value, done } = next.result;
          buffer += decoder.decode(value, { stream: !done });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLine = frame.split(/\r?\n/).find((line) => line.startsWith("data:"));
            if (!dataLine) continue;
            const event: unknown = JSON.parse(dataLine.slice(5).trim());
            if (!isRecord(event)) continue;
            if (event.type === "delta" && typeof event.text === "string") {
              attemptReply += event.text;
              fullReply += event.text;
              setCombinedReply(fullReply);
              setAiResponses((current) => current.map((item) =>
                item.attempt === attempt ? { ...item, status: "يكتب ملفات OpenFilm", reply: attemptReply } : item));
            } else if (event.type === "finish" && typeof event.reason === "string") {
              finishReason = event.reason;
            } else if (event.type === "error") {
              throw new Error(typeof event.message === "string" ? event.message : "توقف مزوّد AI عن تحرير المشروع.");
            } else if (event.type === "done") {
              doneEvent = true;
            }
          }
          if (done) doneEvent = true;
        }
        reader.releaseLock();

        const attemptHasCompleteBundle = (() => {
          try { parseW2MProject(attemptReply); return true; } catch { return false; }
        })();
        if (attemptHasCompleteBundle) {
          fullReply = attemptReply;
          setCombinedReply(fullReply);
        }
        if (timedOut || finishReason === "length" || !doneEvent) {
          if (!fullReply.trim()) throw new Error("لم يصل محتوى من المزوّد؛ تحقق من اتصاله ثم حاول مرة أخرى.");
          throw new Error("توقف رد AI قبل اكتمال ملفات OpenFilm. اضغط «أكمل» لمتابعة الحزمة المحفوظة.");
        }
        try {
          const parsedProject = parseW2MProject(fullReply);
          const assetDiagnostics = motionIconUsageDiagnostics(parsedProject, iconsForPrompt);
          if (assetDiagnostics.length) throw new Error(assetDiagnostics.join("\n"));
        } catch (reason) {
          compileFailure = reason instanceof Error ? reason.message : "تعذّر تحويل الرد إلى حزمة HTML صالحة.";
          if (automaticRepairCount < MAX_AUTOMATIC_ENVELOPE_REPAIRS) {
            automaticRepairCount += 1;
            repairPrompt = motionEnvelopeRepairPrompt(compileFailure, fullReply, originalInstructions);
            message = repairPrompt;
            fullReply = "";
            setError("");
            continue;
          }
          throw reason;
        }
        break;
      }

      setProgress("يتحقق من ملفات المشروع ثم يحدّثها مباشرة في OpenFilm...");
      let nextProject: OpenFilmProject;
      try {
        nextProject = parseW2MProject(fullReply);
        const assetDiagnostics = motionIconUsageDiagnostics(nextProject, iconsForPrompt);
        if (assetDiagnostics.length) throw new Error(assetDiagnostics.join("\n"));
      } catch (reason) {
        compileFailure = reason instanceof Error ? reason.message : "تعذّر تحويل الرد إلى حزمة HTML صالحة.";
        throw reason;
      }
      if (!activeProjectId) throw new Error("لم يتم فتح مشروع OpenFilm لاستقبال التعديلات.");
      const imageReport = await saveOpenFilmProject(activeProjectId, nextProject);
      setProject(nextProject);
      setPendingContinuation(null);
      setDesignEditPrompt("");
      const savedNotice = imageRepairNotice(imageReport, "تم تعديل ملفات المشروع المفتوح؛ OpenFilm يعرض التغييرات مباشرة ويمكنك متابعة التحرير على الـTimeline.");
      setNotice(assetResearchSummary ? `${savedNotice} ${assetResearchSummary}` : savedNotice);
      try {
        const safeName = sanitizeArtifactFilename(nextProject.title, "openfilm-project");
        const delivery = await deliverArtifactToTelegram("motion", `${safeName}.motion.txt`, formatW2MProject(nextProject), "text/plain;charset=utf-8");
        if (delivery.available) setNotice((current) => `${current}${delivery.delivered
          ? " تم إرسال ملف مشروع OpenFilm إلى بوت تيليجرام."
          : ` ${delivery.reason ?? "لم يُرسل الملف إلى تيليجرام."}`}`);
      } catch (reason) {
        setError(`تم تحديث مشروع OpenFilm لكن تعذر إرسال الملف إلى تيليجرام: ${reason instanceof Error ? reason.message : "خطأ غير معروف."}`);
      }
      updateLog(attempt, { status: "تم تحديث مشروع OpenFilm بنجاح" });
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : "تعذر تحرير مشروع OpenFilm.";
      setError(detail);
      if (assetResearchSummary) setNotice(assetResearchSummary);
      if (fullReply.trim() || repairPrompt) {
        if (compileFailure) {
          repairPrompt = motionEnvelopeRepairPrompt(compileFailure, fullReply);
          setPendingContinuation({
            providerId: requestProviderId,
            message,
            reply: fullReply,
            attempt,
            images: requestImages,
            repairPrompt,
            repairing: false,
          });
          updateLog(attempt, { status: "أخطاء تحويل HTML؛ يمكن الإصلاح", error: detail });
        } else {
          setPendingContinuation({
            providerId: requestProviderId,
            message,
            reply: fullReply,
            attempt,
            images: requestImages,
            repairPrompt,
            repairing: Boolean(repairPrompt && attemptReply.trim()),
          });
          updateLog(attempt, { status: "متوقف؛ المشروع محفوظ للمتابعة", error: detail });
        }
      } else if (attempt > 0) {
        updateLog(attempt, { status: "فشل الطلب", error: detail });
      }
    } finally {
      setGenerating(false);
      setProgress("");
    }
  }

  return (
    <section className="motion-studio" dir={language === "ar" ? "rtl" : "ltr"}>
      <header className="motion-heading">
        <div className="motion-heading-copy">
          <div className="motion-icon"><Clapperboard size={22} /></div>
          <div>
            <span>{translate("استوديو إنشاء الفيديو", language)}</span>
            <h2>OPENFILM-AI TASKFLOW EDITION</h2>
            <p>{translate("OpenFilm هو المحرر الوحيد. الذكاء الاصطناعي ينشئ ويعدّل ملفات مشروعه المفتوح مباشرة؛ لا يوجد محرك معاينة أو Timeline بديل.", language)}</p>
          </div>
        </div>
        {onOpenTfCode && <button className="motion-tf-code-link" type="button" onClick={onOpenTfCode}>
          <Code2 size={16} aria-hidden="true" />{translate("افتح TF CODE", language)}
        </button>}
      </header>

      <div className="motion-workspace">
        <aside className="motion-controls">
          <label><span>{translate("مزوّد الذكاء الاصطناعي", language)}</span>
            <select value={providerId} onChange={(event) => setProviderId(event.target.value)} disabled={generating || Boolean(pendingContinuation)}>
              <option value="">{translate("اختر مزوّدًا", language)}</option>
              {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)}
            </select>
          </label>
          <section className="motion-production-setup" aria-label={translate("إعدادات إنتاج الفيديو", language)}>
            <label><span>{translate("نوع الإنتاج", language)}</span>
              <select value={productionType} disabled={generating || Boolean(pendingContinuation)}
                onChange={(event) => {
                  if (isProductionType(event.target.value)) setProductionType(event.target.value);
                }}>
                <option value="cartoon">{translate("فيلم كرتوني", language)}</option>
                <option value="tutorial">{translate("درس تعليمي", language)}</option>
                <option value="story">{translate("قصة مرئية", language)}</option>
                <option value="advertisement">{translate("إعلان", language)}</option>
              </select>
            </label>
            <div className="motion-output-grid">
              <label><span>{translate("مقاس الفيديو", language)}</span>
                <select value={aspectRatio} disabled={generating || Boolean(pendingContinuation)}
                  onChange={(event) => {
                    if (isMotionAspectRatio(event.target.value)) setAspectRatio(event.target.value);
                  }}>
                  <option value="16:9">16:9 · YouTube</option>
                  <option value="9:16">9:16 · Reels / TikTok</option>
                  <option value="1:1">1:1 · مربع</option>
                </select>
              </label>
              <label><span>{translate("المدة المطلوبة", language)}</span>
                <select value={requestedDuration} disabled={generating || Boolean(pendingContinuation) || Boolean(voiceover)}
                  onChange={(event) => {
                    setRequestedDuration(Number(event.target.value));
                    setDurationCustomized(true);
                  }}>
                  <option value={20}>20 {translate("ثانية", language)}</option>
                  <option value={30}>30 {translate("ثانية", language)}</option>
                  <option value={50}>50 {translate("ثانية", language)}</option>
                  <option value={60}>1 {translate("دقيقة", language)}</option>
                  <option value={120}>2 {translate("دقيقتان", language)}</option>
                  <option value={180}>3 {translate("دقائق", language)}</option>
                </select>
              </label>
            </div>
            <label><span>{translate("معدل الإطارات", language)}</span>
              <select value={frameRate} disabled={generating || Boolean(pendingContinuation)}
                onChange={(event) => setFrameRate(Number(event.target.value))}>
                <option value={24}>24 fps · سينمائي</option>
                <option value={30}>30 fps · قياسي</option>
              </select>
            </label>
            <small>{voiceover
              ? translate("مدة الفويس أوفر المرفق هي التي تضبط مدة المشروع.", language)
              : translate("معدل الإطارات يوجّه توقيت الحركة؛ اضبط معدل التشغيل/التصدير أيضًا من OpenFilm.", language)}</small>
          </section>
          <section className="motion-character-board" aria-label={translate("صور الشخصيات المرجعية", language)}>
            <div className="motion-character-heading">
              <strong><ImagePlus size={16} aria-hidden="true" />{translate("الشخصيات المرجعية", language)}</strong>
              <small>{translate("ارفع حتى 3 صور لتوجيه شكل الشخصيات واستمراريتها بين المشاهد.", language)}</small>
            </div>
            <label className="motion-character-upload">
              <ImagePlus size={16} aria-hidden="true" />
              {translate("أضف صور الشخصيات", language)}
              <input type="file" accept="image/jpeg,image/png,image/webp" multiple
                disabled={generating || Boolean(pendingContinuation) || characterReferences.length >= 3}
                onChange={(event) => {
                  void addCharacterReferences(event.currentTarget.files);
                  event.currentTarget.value = "";
                }} />
            </label>
            {characterReferences.length > 0 && <div className="motion-character-list">
              {characterReferences.map((character) => <article key={character.id}>
                <img src={character.dataUrl} alt={character.name} />
                <span title={character.name}>{character.name}</span>
                <button type="button" aria-label={`${translate("إزالة", language)} ${character.name}`}
                  disabled={generating || Boolean(pendingContinuation)}
                  onClick={() => setCharacterReferences((current) => current.filter((item) => item.id !== character.id))}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </article>)}
            </div>}
            <small>{providerImageSupport === "no"
              ? translate("يحلل Florence-2 الصور محليًا؛ لا تُرسل ملفات الصور لهذا المزوّد.", language)
              : translate("تُرسل صور التوجيه إلى مزوّد AI المختار لتوليد المشاهد؛ لا تُرفع إلى مكتبة عامة.", language)}</small>
          </section>
          <label><span>{project ? translate("طلب تعديل المشروع المفتوح", language) : translate("فكرة الفيلم", language)}</span>
            <textarea value={topic} onChange={(event) => setTopic(event.target.value)} rows={5}
              placeholder={translate("صف الفكرة والجمهور والأسلوب البصري. سيبني AI مشاهد HTML أصلية قابلة للتحرير في OpenFilm.", language)} />
          </label>
          <label className="motion-video-upload">
            {processingVideoReference ? <LoaderCircle className="motion-spin" size={17} /> : <Video size={17} />}
            <span>{processingVideoReference
              ? translate("يستخرج لقطات من الفيديو المرجعي...", language)
              : videoReference
                ? translate(`${videoReference.fileName} · 3 لقطات مرجعية`, language)
                : translate("إرفاق فيديو مرجعي للأسلوب البصري (اختياري)", language)}</span>
            <input type="file" accept="video/*" disabled={generating || processingVideoReference || Boolean(pendingContinuation)}
              onChange={(event) => void loadVideoReference(event.target.files?.[0])} />
          </label>
          {videoReference && <small className="motion-reference-note">
            {providerImageSupport === "no"
              ? translate("هذا المزوّد لا يقبل الصور؛ يُرسل إليه وصف Florence-2 المستخرج محليًا فقط. لا يُرفع الفيديو.", language)
              : videoReference.visualDescriptions.length
                ? translate("حلّل Florence-2 اللقطات محليًا. لا يُرفع الفيديو؛ تُرسل الصور الثابتة فقط للمزوّد إذا كان يدعمها.", language)
                : translate("لا يُرفع الفيديو الكامل؛ تُرسل اللقطات الثابتة للمزوّد عند دعمه للصور.", language)}
          </small>}
          <div className="motion-assets motion-html-assets">
            <div className="motion-assets-heading">
              <strong><Shapes size={16} /> مكتبة عناصر HTML للموشن</strong>
              <small>عناصر HTML جاهزة؛ اخترها ليستخدمها الموديل داخل الصفحات مع SVG من Iconify.</small>
            </div>
            <input
              className="motion-html-library-search"
              value={htmlLibraryQuery}
              onChange={(event) => setHtmlLibraryQuery(event.target.value)}
              placeholder="ابحث عن خلفية، عنوان، بطاقة، شكل..."
              aria-label="البحث في مكتبة HTML للموشن"
            />
            <div className="motion-html-library-results">
              {HTML_MOTION_LIBRARY
                .filter((element) => {
                  const query = htmlLibraryQuery.trim().toLowerCase();
                  return !query || `${element.category} ${element.name} ${element.description}`.toLowerCase().includes(query);
                })
                .map((element) => {
                  const selected = selectedHtmlElements.some((item) => item.id === element.id);
                  return (
                    <button
                      type="button"
                      key={element.id}
                      className={selected ? "selected" : ""}
                      onClick={() => toggleHtmlMotionElement(element)}
                      aria-pressed={selected}
                    >
                      <span className="motion-html-preview" dangerouslySetInnerHTML={{ __html: element.html }} />
                      <span><strong>{element.name}</strong><small>{element.category} · {element.description}</small></span>
                    </button>
                  );
                })}
            </div>
            {selectedHtmlElements.length > 0 && (
              <div className="motion-html-selected">
                <strong>العناصر المختارة: {selectedHtmlElements.length}</strong>
                <button type="button" onClick={() => setSelectedHtmlElements([])}>مسح الاختيار</button>
              </div>
            )}
          </div>
          <div className="motion-assets motion-icons-assets">
            <div className="motion-assets-heading">
              <strong><Shapes size={16} /> مكتبة أيقونات SVG المفتوحة من Iconify</strong>
              <small>قبل التصميم، يحدد الذكاء الاصطناعي ما يحتاجه من عناصر ويبحث عنها تلقائيًا. البحث والاختيار اليدويان اختياريان.</small>
            </div>
            <form className="motion-icon-search" onSubmit={(event) => { event.preventDefault(); void searchIcons(); }}>
              <input value={iconQuery} onChange={(event) => setIconQuery(event.target.value)} placeholder="ابحث عن أيقونة، مثل: rocket أو camera..." aria-label="البحث في مكتبة Iconify" />
              <button type="submit" disabled={searchingIcons || iconQuery.trim().length < 2}>
                {searchingIcons ? <LoaderCircle className="motion-spin" size={16} /> : <Search size={16} />}
              </button>
            </form>
            {iconAssets.length > 0 && <div className="motion-icon-results">{iconAssets.map((asset) => {
              const selected = selectedIcons.some((item) => item.id === asset.id);
              return (
              <article key={asset.id}>
                <button type="button" className={selected ? "selected" : ""} onClick={() => toggleMotionIcon(asset)} aria-pressed={selected}>
                  <span className="motion-icon-preview"><img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(asset.svg)}`} alt="" /></span>
                  <span><strong title={asset.title}>{asset.title}</strong><small>{asset.collection} · {asset.license}</small></span>
                </button>
                <a href={asset.sourceUrl} target="_blank" rel="noreferrer" aria-label={translate("مصدر الأيقونة", language)} title={asset.collection}><ExternalLink size={14} /></a>
                <a href={asset.licenseUrl} target="_blank" rel="noreferrer" aria-label={translate("ترخيص الأيقونة", language)} title={asset.license}><ExternalLink size={14} /></a>
              </article>
              );
            })}</div>}
            {selectedIcons.length > 0 && (
              <div className="motion-html-selected">
                <strong>الأيقونات المختارة: {selectedIcons.length}</strong>
                <button type="button" onClick={() => setSelectedIcons([])}>مسح الاختيار</button>
              </div>
            )}
          </div>
          <label className="motion-audio-upload">
            <Upload size={17} />
            <span>{voiceover ? translate(`${voiceover.file.name} · ${voiceover.duration.toFixed(1)} ثانية`, language) : translate("إرفاق فويس أوفر بمسار OpenFilm", language)}</span>
            <input type="file" accept="audio/*" onChange={(event) => void loadVoiceover(event.target.files?.[0])} />
          </label>
          <button type="button" className={`motion-record-button${recordingVoice ? " recording" : ""}`}
            onClick={() => recordingVoice ? stopVoiceRecording() : void startVoiceRecording()}
            disabled={generating || Boolean(pendingContinuation)}>
            {recordingVoice ? <Square size={15} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
            {recordingVoice ? translate("إيقاف تسجيل الصوت", language) : translate("سجّل التعليق بصوتك", language)}
          </button>
          {voiceover && <div className="motion-voiceover"><Headphones size={17} /><span><strong>{voiceover.file.name}</strong><small>{translate("يُحلّل محليًا لاكتشاف فترات الصوت المنخفضة؛ لا يُرسل الصوت إلى مزوّد AI.", language)}</small></span></div>}
          <button className="motion-generate" type="button" onClick={() => void generate()} disabled={!providerId || !topic.trim() || generating || processingVideoReference}>
            {generating ? <LoaderCircle className="motion-spin" /> : <Sparkles size={18} />}
            {generating ? translate("يعدّل المشروع...", language) : project ? translate("أنشئ / عدّل في OpenFilm", language) : translate("ابدأ مشروع OpenFilm بالذكاء الاصطناعي", language)}
          </button>
          {pendingContinuation && <button className="motion-continue" type="button" onClick={() => void generate(undefined, pendingContinuation)} disabled={generating}>
            {generating ? <LoaderCircle className="motion-spin" size={17} /> : <WandSparkles size={17} />}
            {translate(pendingContinuation.repairPrompt && !pendingContinuation.repairing ? "أصلح HTML والتقسيم" : "أكمل من موضع التوقف", language)}
          </button>}
          {progress && <div className="motion-generation-progress" role="status">{translate(progress, language)}</div>}
          {error && <div className="motion-error" role="alert">{translate(error, language)}</div>}
        </aside>

        <div className="motion-preview-panel">
          <div className="motion-export-row">
            <label className="motion-editor-mode"><span>{translate("مكان OpenFilm", language)}</span>
              <select value={editorMode} onChange={(event) => setEditorMode(event.target.value === "outside" ? "outside" : "inside")}>
                <option value="inside">{translate("داخل الموقع", language)}</option><option value="outside">{translate("تبويب مستقل", language)}</option>
              </select>
            </label>
            <button type="button" onClick={() => void openExistingProject()} disabled={openingEditor || generating}>
              {openingEditor ? <LoaderCircle className="motion-spin" /> : <ExternalLink size={17} />}
              {openingEditor ? translate("يفتح OpenFilm...", language) : projectId ? translate("افتح OpenFilm", language) : savedProject ? translate(`افتح آخر مشروع: ${savedProject.title}`, language) : translate("أنشئ مشروع OpenFilm فارغًا", language)}
            </button>
            {editorUrl && <a href={editorUrl} target="_blank" rel="noreferrer">{translate("فتح في نافذة مستقلة", language)} <ExternalLink size={14} /></a>}
          </div>
          <div className="motion-preview">
            {editorUrl
              ? <iframe className="motion-openfilm-frame" title="OPENFILM-AI TASKFLOW EDITION" src={editorUrl} allow="clipboard-read; clipboard-write; fullscreen" />
              : <div className="motion-editor-placeholder"><Clapperboard size={42} /><h3>{translate("مشروع OpenFilm سيظهر هنا", language)}</h3><p>{translate("اكتب الفكرة واضغط بدء المشروع؛ سيُفتح المحرر الحقيقي، ثم يكتب AI المشاهد بداخله.", language)}</p></div>}
          </div>
          {projectId && <div className="motion-editor-panel">
            <div><strong>{project?.title ?? translate("مشروع OpenFilm متصل", language)}</strong><span>{translate("المحرر يعرض المشروع من ملفاته الأصلية. أي تعديل من AI ينعكس على الـTimeline والمعاينة.", language)}</span></div>
            <button className="motion-image-repair" type="button" onClick={() => void repairMissingImages()} disabled={repairingImages}>
              {repairingImages ? <LoaderCircle className="motion-spin" size={15} /> : <ImagePlus size={15} />}
              {repairingImages ? translate("يبحث عن الصور المفقودة...", language) : translate("إصلاح الصور المفقودة", language)}
            </button>
            <form className="motion-ai-assistant" onSubmit={(event) => { event.preventDefault(); void generate(designEditPrompt); }}>
              <label htmlFor="motion-design-edit">{translate("اطلب من AI تعديل المشروع الحالي", language)}</label>
              <div>
                <input id="motion-design-edit" value={designEditPrompt} onChange={(event) => setDesignEditPrompt(event.target.value)} placeholder={translate("مثال: غيّر مشهد البداية مع الحفاظ على بقية الفيلم", language)} />
                <button type="submit" disabled={!providerId || !designEditPrompt.trim() || generating}>
                  {generating ? <LoaderCircle className="motion-spin" size={16} /> : <WandSparkles size={16} />} {translate("تعديل داخل OpenFilm", language)}
                </button>
              </div>
            </form>
          </div>}
        </div>
      </div>
      {notice && <div className="motion-notice" role="status">{translate(notice, language)}</div>}
      <details className="motion-ai-log">
        <summary>{translate("سجل تحرير OpenFilm ·", language)} {aiResponses.length} {translate("طلب", language)}</summary>
        <div className="motion-ai-log-content">
          {aiResponses.map((entry) => <article key={entry.attempt}>
            <header><strong>{translate("الطلب", language)} {entry.attempt}</strong><span>{translate(entry.status, language)}</span></header>
            {entry.error && <p className="motion-ai-log-error">{translate(entry.error, language)}</p>}
            <pre dir="ltr">{entry.reply || translate("لم يصل رد بعد.", language)}</pre>
          </article>)}
          {combinedReply && <article><header><strong>{translate("حزمة المشروع المجمّعة", language)}</strong></header><pre dir="ltr">{combinedReply}</pre></article>}
        </div>
      </details>
    </section>
  );
}
