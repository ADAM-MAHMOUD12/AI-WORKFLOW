import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Mic,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { API_BASE, apiFetch } from "./api";
import "./SpeakingTrainer.css";

type Provider = {
  id: string;
  name: string;
  kind: "openai_compatible" | "ollama";
  model: string;
  is_default: boolean;
};

type PracticeQuestion = {
  prompt: string;
  cueCard?: string[];
};

function parseGeneratedQuestions(reply: string): PracticeQuestion[] {
  const json = reply.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("لم يرجع المزوّد أسئلة بصيغة صحيحة. حاول مرة أخرى.");
  }
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && "questions" in parsed
      ? (parsed as { questions: unknown }).questions
      : null;
  if (!Array.isArray(items)) throw new Error("لم يرجع المزوّد قائمة أسئلة صالحة. حاول مرة أخرى.");

  const questions = items.slice(0, 5).map((item): PracticeQuestion | null => {
    if (!item || typeof item !== "object" || !("prompt" in item) || typeof item.prompt !== "string") return null;
    const prompt = item.prompt.trim();
    if (!prompt || prompt.length > 300) return null;
    const cueCard = "cueCard" in item && Array.isArray(item.cueCard)
      ? item.cueCard.filter((point): point is string => typeof point === "string").map((point) => point.trim()).filter(Boolean).slice(0, 5)
      : undefined;
    return { prompt, ...(cueCard?.length ? { cueCard } : {}) };
  });
  const validQuestions = questions.filter((question): question is PracticeQuestion => question !== null);
  if (!validQuestions.length || validQuestions.length !== questions.length) {
    throw new Error("بعض الأسئلة المولّدة غير مكتملة. حاول مرة أخرى.");
  }
  return validQuestions;
}

type TutorMood = "encouraging" | "playful" | "calm" | "focused";
type AvatarActivity = "idle" | "listening" | "transcribing" | "thinking" | "speaking" | "encouraging";
type VoiceLanguage = "ar" | "en";

type BrowserSpeechRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

const tutorMoods: Array<{ id: TutorMood; label: string; description: string; instruction: string; greeting: string }> = [
  { id: "encouraging", label: "مشجّع", description: "ودود ويركّز على التقدّم.", instruction: "كن مدربًا مشجعًا ودافئًا، احتفل بما نجح فيه المتعلم، وصغ النقد بلطف.", greeting: "كل محاولة بتقرّبك من هدفك!" },
  { id: "playful", label: "ساخر بلطف", description: "مزاح خفيف من غير إحراج.", instruction: "استخدم دعابة مصرية خفيفة وذكية ولمسة سخرية محببة عند الملاءمة، من دون إهانة المتعلم أو التقليل منه. اجعل التصحيح واضحًا والاحترام حاضرًا دائمًا.", greeting: "يلا نلمّع الإنجليزي ده من غير دراما!" },
  { id: "calm", label: "هادئ", description: "إيقاع هادئ وملاحظات مطمئنة.", instruction: "كن هادئًا ومطمئنًا، استخدم لغة بسيطة ومتزنة، وقدّم خطوة واحدة واضحة في كل مرة.", greeting: "براحتك، خُد وقتك وفكّر." },
  { id: "focused", label: "مدرّب حازم", description: "مباشر ودقيق مع احترام.", instruction: "كن مدربًا حازمًا ومباشرًا، أعطِ ملاحظات دقيقة وعملية، من دون قسوة أو إحباط.", greeting: "جاهز؟ خلّينا نشتغل على إجابة قوية." },
];

const SPEECH_SAMPLES: Record<VoiceLanguage, string> = {
  ar: "أهلًا بك في تدريب المحادثة. خذ نفسًا وابدأ عندما تكون مستعدًا.",
  en: "Welcome to your speaking practice. Take a breath and begin when you are ready.",
};

const practiceParts: Array<{ title: string; description: string; duration: string; questions: PracticeQuestion[] }> = [
  {
    title: "Part 1 · Interview",
    description: "أسئلة قصيرة عن حياتك واهتماماتك اليومية.",
    duration: "4–5 دقائق",
    questions: [
      { prompt: "Do you work or are you a student?" },
      { prompt: "What do you like most about the place where you live?" },
      { prompt: "How do you usually spend your weekends?" },
      { prompt: "Do you enjoy reading? Why or why not?" },
    ],
  },
  {
    title: "Part 2 · Long turn",
    description: "حضّر دقيقة، ثم تحدث لمدة تصل إلى دقيقتين عن الموضوع.",
    duration: "3–4 دقائق",
    questions: [
      { prompt: "Describe a skill you would like to learn.", cueCard: ["what the skill is", "when you first became interested in it", "how you would learn it", "and explain why you want to learn it"] },
      { prompt: "Describe a place you visited that you would like to visit again.", cueCard: ["where it is", "when you went there", "what you did there", "and explain why you would like to visit it again"] },
      { prompt: "Describe a person who has influenced you.", cueCard: ["who this person is", "how you know them", "what they have done", "and explain how they influenced you"] },
    ],
  },
  {
    title: "Part 3 · Discussion",
    description: "ناقش أفكارًا عامة مرتبطة بموضوع الجزء الثاني.",
    duration: "4–5 دقائق",
    questions: [
      { prompt: "Why do some people find it easier to learn new skills than others?" },
      { prompt: "How has technology changed the way people learn?" },
      { prompt: "Should schools focus more on practical skills or academic subjects?" },
      { prompt: "Do you think people will have more free time in the future?" },
    ],
  },
];

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch(`${API_BASE}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch {
    throw new Error("تعذّر الاتصال بخدمة TaskFlow. تحقق من اتصالك بالإنترنت ثم حاول مجددًا.");
  }

  if (!response.ok) {
    let message = `حدث خطأ (${response.status})`;
    try {
      const body = await response.json() as { detail?: unknown };
      if (typeof body.detail === "string") message = body.detail;
    } catch {
      // Keep the fallback error message when the server does not return JSON.
    }
    throw new Error(message);
  }

  return await response.json() as T;
}

export default function SpeakingTrainer({ onOpenProviders }: { onOpenProviders: () => void }) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerId, setProviderId] = useState("");
  const [partIndex, setPartIndex] = useState(0);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [generatedQuestions, setGeneratedQuestions] = useState<PracticeQuestion[][]>([[], [], []]);
  const [questionRequest, setQuestionRequest] = useState("");
  const [answer, setAnswer] = useState("");
  const [feedback, setFeedback] = useState("");
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [generatingQuestions, setGeneratingQuestions] = useState(false);
  const [preparingSpeech, setPreparingSpeech] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const [mood, setMood] = useState<TutorMood>("encouraging");
  const [avatarActivity, setAvatarActivity] = useState<AvatarActivity>("idle");
  const [speaking, setSpeaking] = useState(false);
  const [speechLanguage, setSpeechLanguage] = useState<VoiceLanguage>("en");
  const recordingBaseRef = useRef("");
  const browserRecognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  const part = practiceParts[partIndex];
  const currentQuestions = [...part.questions, ...(generatedQuestions[partIndex] ?? [])];
  const question = currentQuestions[questionIndex % currentQuestions.length];
  const selectedProvider = providers.find((provider) => provider.id === providerId);
  const selectedMood = tutorMoods.find((item) => item.id === mood) ?? tutorMoods[0];
  const avatarStatus: Record<AvatarActivity, string> = {
    idle: "جاهز للتدريب",
    listening: "بيسمعك",
    transcribing: "بيحوّل كلامك",
    thinking: "بيراجع إجابتك",
    speaking: "بيكلمك",
    encouraging: "مبسوط بتقدمك",
  };

  useEffect(() => {
    let active = true;
    request<Provider[]>("/api/providers")
      .then((items) => {
        if (!active) return;
        setProviders(items);
        setProviderId(items.find((item) => item.is_default)?.id ?? items[0]?.id ?? "");
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "تعذّر تحميل مزوّدي الذكاء الاصطناعي.");
      })
      .finally(() => {
        if (active) setLoadingProviders(false);
      });
    return () => {
      active = false;
      browserRecognitionRef.current?.stop();
      window.speechSynthesis?.cancel();
    };
  }, []);

  useEffect(() => {
    if (avatarActivity !== "encouraging") return;
    const timer = window.setTimeout(() => setAvatarActivity("idle"), 1600);
    return () => window.clearTimeout(timer);
  }, [avatarActivity]);

  async function speakText(text: string, language: VoiceLanguage) {
    stopSpeaking();
    setError("");
    setAvatarActivity("thinking");

    if ("speechSynthesis" in window) {
      const utterance = new SpeechSynthesisUtterance(text.slice(0, 5000));
      utterance.lang = language === "ar" ? "ar-JO" : "en-US";
      const voices = window.speechSynthesis.getVoices();
      const matching = voices.find((voice) => voice.lang.toLowerCase().startsWith(language === "ar" ? "ar" : "en"));
      if (matching) utterance.voice = matching;
      utterance.onstart = () => {
        setSpeaking(true);
        setAvatarActivity("speaking");
      };
      utterance.onend = () => {
        setSpeaking(false);
        setAvatarActivity("idle");
      };
      utterance.onerror = () => {
        setSpeaking(false);
        setAvatarActivity("idle");
        setError("تعذّر تشغيل صوت المتصفح. اختَر لغة صوت من إعدادات النظام أو استخدم متصفحًا يدعم SpeechSynthesis.");
      };
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
      return;
    }

    setAvatarActivity("idle");
    setError("المتصفح لا يدعم صوت النطق. استخدم Chrome أو Edge حديثًا.");
  }

  function stopSpeaking() {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    setAvatarActivity("idle");
  }

  function changePart(index: number) {
    stopSpeaking();
    setPartIndex(index);
    setQuestionIndex(0);
    setAnswer("");
    setFeedback("");
    setError("");
  }

  function changeQuestion(direction: number) {
    stopSpeaking();
    setQuestionIndex((current) => (current + direction + currentQuestions.length) % currentQuestions.length);
    setAnswer("");
    setFeedback("");
    setError("");
  }

  function stopRecording() {
    const browserRecognition = browserRecognitionRef.current;
    if (browserRecognition) {
      browserRecognition.onend = null;
      browserRecognition.stop();
      browserRecognitionRef.current = null;
      setRecording(false);
      setAvatarActivity("idle");
      return;
    }
    setRecording(false);
    setAvatarActivity("idle");
  }

  function toggleRecording() {
    if (recording) {
      stopRecording();
      return;
    }
    const browserSpeechWindow = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const Recognition = browserSpeechWindow.SpeechRecognition ?? browserSpeechWindow.webkitSpeechRecognition;

    if (Recognition) {
      try {
        const recognition = new Recognition();
        recognition.lang = speechLanguage === "ar" ? "ar-JO" : "en-US";
        recognition.continuous = true;
        recognition.interimResults = true;
        recordingBaseRef.current = answer.trim();
        setRecording(true);
        setAvatarActivity("listening");
        setError("");
        recognition.onresult = (event) => {
          const transcripts: string[] = [];
          for (let i = 0; i < event.results.length; i += 1) {
            const item = event.results[i]?.[0];
            if (item?.transcript) transcripts.push(item.transcript);
          }
          const prefix = recordingBaseRef.current.trim();
          setAnswer([prefix, transcripts.join(" ")].filter(Boolean).join(" "));
          setAvatarActivity("transcribing");
        };
        recognition.onerror = () => {
          setError("تعذّر الاستماع من المتصفح. تأكد من إذن الميكروفون واستخدم Chrome أو Edge.");
          setAvatarActivity("idle");
          setRecording(false);
        };
        recognition.onend = () => {
          browserRecognitionRef.current = null;
          setRecording(false);
          setAvatarActivity((current) => current === "transcribing" ? "encouraging" : "idle");
        };
        browserRecognitionRef.current = recognition;
        recognition.start();
        return;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "تعذّر تشغيل التعرف على الكلام في المتصفح.");
      }
    }

    setError("التعرّف على الكلام غير مدعوم في هذا المتصفح. استخدم Chrome أو Edge حديثًا أو اكتب إجابتك.");
  }

  function readQuestion() {
    if (speaking) stopSpeaking();
    else void speakText(question.prompt, "en");
  }

  async function generateQuestions(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const topic = questionRequest.trim();
    if (!topic || generatingQuestions) return;
    if (!providerId) {
      setError("أضف مزوّد ذكاء اصطناعي من إعدادات «مزوّدو AI» لتوليد أسئلة جديدة.");
      return;
    }

    const targetPartIndex = partIndex;
    const targetPart = practiceParts[targetPartIndex];
    const existingQuestions = generatedQuestions[targetPartIndex] ?? [];
    setGeneratingQuestions(true);
    setError("");
    setAvatarActivity("thinking");
    try {
      const result = await request<{ reply: string }>("/api/chat", {
        method: "POST",
        body: JSON.stringify({
          provider_id: providerId,
          message: `أنشئ 3 أسئلة جديدة وغير مكررة لتدريب IELTS Speaking في ${targetPart.title}. طلب المستخدم أو الموضوع: ${topic}\nالأسئلة الثابتة الموجودة لتجنب تكرارها: ${targetPart.questions.map((item) => item.prompt).concat(existingQuestions.map((item) => item.prompt)).join(" | ")}\nاكتب نص الأسئلة ونقاط بطاقة المهمة بالإنجليزية. في Part 2 اجعل كل عنصر بطاقة مهمة cueCard تضم 3 إلى 5 نقاط إرشادية. في الأجزاء الأخرى لا تضف cueCard. أعد JSON فقط بهذا الشكل: {"questions":[{"prompt":"...","cueCard":["..."]}]}.`,
          system_prompt: "أنت كاتب أسئلة تدريبية لاختبار IELTS Speaking. اتبع طلب المستخدم، اكتب أسئلة طبيعية مناسبة للجزء المحدد، ولا تكرر الأسئلة الموجودة. أخرج JSON صالحًا فقط بلا Markdown أو شرح. لكل سؤال استخدم prompt كنص، وأضف cueCard كمصفوفة نصوص في Part 2 فقط.",
          temperature: 0.7,
          max_tokens: 1000,
        }),
      });
      const questions = parseGeneratedQuestions(result.reply);
      setGeneratedQuestions((current) => current.map((items, index) => index === targetPartIndex ? [...items, ...questions] : items));
      if (partIndex === targetPartIndex) {
        setQuestionIndex(targetPart.questions.length + existingQuestions.length);
        setAnswer("");
        setFeedback("");
      }
      setQuestionRequest("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر توليد أسئلة جديدة.");
    } finally {
      setGeneratingQuestions(false);
      setAvatarActivity((current) => current === "thinking" ? "idle" : current);
    }
  }

  async function speakFeedback() {
    if (preparingSpeech || speaking) return;
    if (!providerId) {
      setError("اختر مزوّد ذكاء اصطناعي لتشكيل النص قبل تحويله إلى صوت.");
      return;
    }

    const plainText = feedback
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^\s*[-+]\s+/gm, "")
      .replace(/^\s*#{1,6}\s+/gm, "")
      .replace(/[*_~`]/g, "")
      .trim()
      .slice(0, 5000);
    setPreparingSpeech(true);
    setError("");
    setAvatarActivity("thinking");
    try {
      const result = await request<{ reply: string }>("/api/chat", {
        method: "POST",
        body: JSON.stringify({
          provider_id: providerId,
          message: `شكّل النص العربي التالي تشكيلًا كاملًا مناسبًا للنطق الطبيعي. أعد النص نفسه فقط دون تغيير معناه أو تلخيصه أو إضافة أي شرح. ضع الحركات على الكلمات العربية، واترك الكلمات الإنجليزية كما هي. النص:\n${plainText}`,
          system_prompt: "أنت مساعد متخصص في التشكيل العربي للنصوص المعدّة للتحويل إلى كلام. أعد النص كاملًا مع التشكيل الواضح لكل الكلمات العربية، وحافظ على ترتيب الكلمات وعلامات الترقيم والكلمات الإنجليزية. لا تضف مقدمة أو Markdown أو تعليقًا.",
          temperature: 0,
          max_tokens: 2400,
        }),
      });
      const vocalizedText = result.reply.trim();
      if (!vocalizedText) throw new Error("عاد المزوّد بنص فارغ بدل النص المشكول.");
      await speakText(vocalizedText, "ar");
    } catch (reason) {
      setAvatarActivity("idle");
      setError(reason instanceof Error ? reason.message : "تعذّر تشكيل ملاحظات المدرّب صوتيًا.");
    } finally {
      setPreparingSpeech(false);
    }
  }

  async function evaluateAnswer(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!answer.trim() || evaluating) return;
    if (!providerId) {
      setError("أضف مزوّد ذكاء اصطناعي من إعدادات «مزوّدو AI» لتقييم الإجابة.");
      return;
    }

    setEvaluating(true);
    setError("");
    setFeedback("");
    setAvatarActivity("thinking");
    try {
      const moodInstruction = tutorMoods.find((item) => item.id === mood)?.instruction ?? tutorMoods[0].instruction;
      const result = await request<{ reply: string }>("/api/chat", {
        method: "POST",
        body: JSON.stringify({
          provider_id: providerId,
          message: `قيّم إجابة المتعلم في تدريب IELTS Speaking غير الرسمي. الجزء: ${part.title}. السؤال: ${question.prompt}${question.cueCard ? `\nنقاط بطاقة المهمة: ${question.cueCard.join("; ")}` : ""}\nلغة الإجابة: ${speechLanguage === "en" ? "الإنجليزية" : "العربية"}. إجابة المتعلم:\n${answer.trim()}\n\nاكتب التقييم بالعربية. إذا كانت الإجابة بالعربية، وضّح أنه لا يمكن تقدير مستوى IELTS Speaking من إجابة ليست بالإنجليزية، ولا تمنح نطاقًا رقميًا؛ اقترح ترجمة قصيرة وطبيعية إلى الإنجليزية للتدريب. إذا كانت بالإنجليزية، ابدأ بتقدير تقريبي للنطاق الكلي من 0 إلى 9 مع توضيح أنه تقدير تدريبي غير رسمي وليس نتيجة IELTS حقيقية. قيّم بإيجاز الطلاقة والترابط، المفردات، القواعد، والنطق (قيّم النطق بحذر لأن المتاح نص مفرغ وليس الصوت). اذكر نقطتي قوة، أهم نقطتين للتحسين، ثم مثالًا قصيرًا على صياغة أقوى مع الحفاظ على معنى المتعلم. لا تخترع أخطاء نطق لا تظهر في النص.`,
          system_prompt: `أنت مدرّب محادثة IELTS مستقل ودقيق. قيّم النص وفق معايير IELTS Speaking العامة، ولا تدّع أنك ممتحن رسمي أو أن التقدير نتيجة معتمدة. ${moodInstruction} كن محددًا وبنّاءً، ولا تبالغ في الدرجة.`,
          temperature: 0.3,
          max_tokens: 1200,
        }),
      });
      setFeedback(result.reply);
      setAvatarActivity(speechLanguage === "en" ? "encouraging" : "idle");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر تقييم الإجابة.");
    } finally {
      setEvaluating(false);
      setAvatarActivity((current) => current === "thinking" ? "idle" : current);
    }
  }

  function resetAnswer() {
    stopRecording();
    setAnswer("");
    setFeedback("");
    setError("");
    setAvatarActivity("idle");
  }

  return (
    <section className="speaking-trainer">
      <header className="speaking-heading">
        <div>
          <span className="speaking-eyebrow"><Sparkles size={14} /> IELTS PRACTICE STUDIO</span>
          <h2>مدرّب المحادثة الصوتي</h2>
          <p>تدرّب على أجزاء اختبار المحادثة وسجّل إجابتك لتحصل على ملاحظات عملية.</p>
        </div>
        <label className="speaking-provider">
          <span>مزوّد التقييم · راجع تسعيرة مزوّدك</span>
          {loadingProviders ? <span className="speaking-provider-loading"><LoaderCircle size={15} /> جاري التحميل</span> : providers.length ? (
            <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
              {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)}
            </select>
          ) : <button type="button" className="speaking-link-button" onClick={onOpenProviders}>إعداد مزوّد AI</button>}
        </label>
      </header>

      <div className="speaking-notice"><CircleAlert size={17} /><span>التعرّف على الكلام والنطق يعتمدان على دعم المتصفح والأصوات المتاحة فيه؛ قد تُرسل خدمة المتصفح الصوت للتعرّف عليه. لا تُنزّل المنصة نماذج صوتية. التقييم وتوليد الأسئلة يرسلان النص إلى مزوّد AI المختار وقد تترتب عليهما رسوم حسب خطتك.</span></div>

      <section className="speaking-avatar-panel" aria-label="شخصية المدرّب">
        <div className={`speaking-avatar mood-${mood} activity-${avatarActivity}`} role="img" aria-label={`${selectedMood.label}، ${avatarActivity === "speaking" ? "يتحدث" : avatarActivity === "listening" ? "يستمع" : avatarActivity === "transcribing" ? "يفرّغ التسجيل" : avatarActivity === "thinking" ? "يفكر" : "مستعد"}`}>
          <span className="speaking-avatar-halo" />
          <svg className="speaking-avatar-face" viewBox="0 0 180 190" aria-hidden="true">
            <defs>
              <linearGradient id="speaking-hair-gradient" x1="0" x2="1" y1="0" y2="1">
                <stop offset="0" stopColor="#526b79" />
                <stop offset="1" stopColor="#243846" />
              </linearGradient>
              <linearGradient id="speaking-fringe-gradient" x1="0" x2="1" y1="0" y2="1">
                <stop offset="0" stopColor="#526b79" />
                <stop offset="1" stopColor="#344c5a" />
              </linearGradient>
              <linearGradient id="speaking-skin-gradient" x1="0" x2="1" y1="0" y2="1">
                <stop offset="0" stopColor="#edbd98" />
                <stop offset="1" stopColor="#c98668" />
              </linearGradient>
            </defs>
            <ellipse cx="90" cy="177" rx="57" ry="9" fill="#050a11" opacity=".22" />
            <path className="speaking-avatar-hair" d="M35 88C28 46 49 15 88 13c40-2 64 25 58 70l-11-13c-10-12-17-25-20-35-15 17-39 27-72 29l-8 24z" />
            <path className="speaking-avatar-neck" d="M72 137h36v24H72z" />
            <path className="speaking-avatar-body" d="M27 188c5-29 28-45 63-45s58 16 63 45z" />
            <path className="speaking-avatar-shirt" d="m66 146 24 22 24-22 13 8 15 34H38l15-34z" />
            <path className="speaking-avatar-lapel" d="m66 145 24 23-16 10-17-27zm48 0-24 23 16 10 17-27z" />
            <path className="speaking-avatar-tie" d="m87 166 3 3 3-3 5 7-5 15h-6l-5-15z" />
            <circle className="speaking-avatar-pin" cx="118" cy="173" r="3" />
            <path className="speaking-avatar-ear" d="M43 83c-12-5-17 2-14 16 2 9 8 14 16 12m92-28c12-5 17 2 14 16-2 9-8 14-16 12" />
            <path className="speaking-avatar-skin" d="M48 61c0-25 16-40 42-40s42 15 42 40v40c0 25-18 42-42 42s-42-17-42-42z" />
            <path className="speaking-avatar-fringe" d="M43 68C39 37 57 14 88 13c21-1 37 8 46 25-17-5-28-14-31-23-14 16-34 24-59 26z" />
            <path d="M54 47c15-4 28-12 37-23" fill="none" stroke="#d4e5e9" strokeWidth="2" strokeLinecap="round" opacity=".3" />
            <path className="speaking-avatar-brow brow-left" d="M62 77c7-5 17-5 23 0" />
            <path className="speaking-avatar-brow brow-right" d="M96 77c7-5 17-5 23 0" />
            <ellipse className="speaking-avatar-eye-white eye-left" cx="74" cy="88" rx="8" ry="6" />
            <ellipse className="speaking-avatar-eye-white eye-right" cx="108" cy="88" rx="8" ry="6" />
            <ellipse className="speaking-avatar-eye eye-left" cx="75" cy="88" rx="4.3" ry="5.2" />
            <ellipse className="speaking-avatar-eye eye-right" cx="107" cy="88" rx="4.3" ry="5.2" />
            <circle className="speaking-avatar-eye-glint" cx="76.5" cy="86" r="1.5" />
            <circle className="speaking-avatar-eye-glint" cx="108.5" cy="86" r="1.5" />
            <path d="M63 94c5 3 12 4 19 2m25 0c7 2 14 1 19-2" fill="none" stroke="#bb765f" strokeWidth="1.6" strokeLinecap="round" opacity=".48" />
            <path className="speaking-avatar-lash" d="M65 85l-3-2m49 2 3-2" />
            <path className="speaking-avatar-nose" d="M89 91c-2 11-7 19-3 21 3 2 7 2 10 0" />
            <path className="speaking-avatar-mouth mouth-smile" d="M74 121c9 12 23 12 32 0" />
            <path className="speaking-avatar-mouth mouth-smirk" d="M74 123c10 6 22 2 32-4" />
            <path className="speaking-avatar-mouth mouth-neutral" d="M77 124h27" />
            <ellipse className="speaking-avatar-mouth-open" cx="91" cy="126" rx="8" ry="3" />
            <path className="speaking-avatar-blush blush-left" d="M54 108c6-4 12-4 17 0" />
            <path className="speaking-avatar-blush blush-right" d="M105 108c6-4 12-4 17 0" />
          </svg>
          <span className="speaking-avatar-wave wave-one" />
          <span className="speaking-avatar-wave wave-two" />
        </div>
        <div className="speaking-avatar-content">
          <div className="speaking-avatar-title"><div><span className="speaking-eyebrow">مدرّبك الافتراضي</span><h3>سامي <span>·</span> {avatarStatus[avatarActivity]}</h3></div><span className={`speaking-live-dot ${avatarActivity}`} /></div>
          <p className="speaking-avatar-line">{avatarActivity === "listening" ? "سامعك... خُد راحتك، وأنا مستني." : avatarActivity === "transcribing" ? "لحظة، بحوّل كلامك إلى نص عبر المتصفح..." : avatarActivity === "thinking" ? "براجع إجابتك عشان أديك ملاحظات دقيقة..." : avatarActivity === "speaking" ? "بستخدم صوت النطق المتاح في المتصفح." : avatarActivity === "encouraging" ? "عاش! دي خطوة حلوة لقدّام." : selectedMood.greeting}</p>
          <div className="speaking-moods" role="group" aria-label="أسلوب المدرّب">
            {tutorMoods.map((item) => <button type="button" key={item.id} className={mood === item.id ? "active" : ""} title={item.description} aria-pressed={mood === item.id} onClick={() => setMood(item.id)}>{item.label}</button>)}
          </div>
          <div className="speaking-voices">
            {(Object.keys(SPEECH_SAMPLES) as VoiceLanguage[]).map((language) => {
              return <div className="speaking-voice-row" key={language}>
                <span><strong>{language === "ar" ? "العربية · صوت المتصفح" : "English · browser voice"}</strong><small>استخدم الصوت المتاح في المتصفح</small></span>
                <button type="button" disabled={speaking} onClick={() => void speakText(SPEECH_SAMPLES[language], language)}><Volume2 size={14} /> تجربة</button>
              </div>;
            })}
          </div>
          <div className="speaking-transcription">
            <span><strong>تحويل الكلام إلى نص</strong><small>Web Speech API · بحسب دعم المتصفح</small></span>
            <span className="speaking-ready"><CheckCircle2 size={14} /> بلا تنزيل نماذج</span>
          </div>
        </div>
      </section>

      <nav className="speaking-parts" aria-label="أجزاء اختبار المحادثة">
        {practiceParts.map((item, index) => (
          <button type="button" key={item.title} className={index === partIndex ? "active" : ""} onClick={() => changePart(index)}>
            <span>0{index + 1}</span><strong>{item.title.split("·")[1]}</strong><small>{item.duration}</small>
          </button>
        ))}
      </nav>

      <div className="speaking-workspace">
        <main className="speaking-main-card">
          <div className="speaking-card-top">
            <span className="speaking-part-label">{part.title}</span>
            <span className="speaking-time">{part.duration}</span>
          </div>
          <p className="speaking-part-description">{part.description}</p>
          <div className="speaking-question">
            <span>السؤال {questionIndex + 1}</span>
            <h3>{question.prompt}</h3>
            {question.cueCard && <ul>{question.cueCard.map((point) => <li key={point}>{point}</li>)}</ul>}
            <button type="button" className="speaking-read-button" onClick={readQuestion}><Volume2 size={16} /> {speaking ? "إيقاف الصوت" : "استمع للسؤال"}</button>
          </div>

          <form className="speaking-generate-form" onSubmit={generateQuestions}>
            <label htmlFor="speaking-question-request">اطلب أسئلة جديدة من AI</label>
            <div>
              <input
                id="speaking-question-request"
                value={questionRequest}
                onChange={(event) => setQuestionRequest(event.target.value)}
                placeholder="مثال: أسئلة عن السفر والتقنية"
                maxLength={240}
              />
              <button type="submit" disabled={generatingQuestions || !questionRequest.trim() || !selectedProvider}>
                {generatingQuestions ? <><LoaderCircle size={15} className="speaking-spinner" /> جارٍ التوليد...</> : <><Sparkles size={15} /> ولّد أسئلة</>}
              </button>
            </div>
            <small>{generatedQuestions[partIndex]?.length ?? 0} سؤال مضاف لهذا الجزء · تُستخدم خدمة المزوّد المختار</small>
          </form>

          <form onSubmit={evaluateAnswer}>
            <div className="speaking-input-language">
              <span>لغة تسجيل الإجابة</span>
              <div role="group" aria-label="لغة التفريغ الصوتي">
                <button type="button" className={speechLanguage === "en" ? "active" : ""} aria-pressed={speechLanguage === "en"} onClick={() => setSpeechLanguage("en")}>English</button>
                <button type="button" className={speechLanguage === "ar" ? "active" : ""} aria-pressed={speechLanguage === "ar"} onClick={() => setSpeechLanguage("ar")}>العربية</button>
              </div>
            </div>
            <label className="speaking-answer-label" htmlFor="speaking-answer">{speechLanguage === "en" ? "إجابتك بالإنجليزية" : "إجابتك بالعربية"}</label>
            <textarea id="speaking-answer" value={answer} onChange={(event) => { setAnswer(event.target.value); setFeedback(""); }} placeholder={speechLanguage === "en" ? "اكتب إجابتك هنا أو سجّلها..." : "اكتب إجابتك هنا أو سجّلها بالعربية..."} rows={7} />
            <div className="speaking-answer-meta"><span>{answer.trim().split(/\s+/).filter(Boolean).length} كلمة</span><button type="button" className="speaking-reset" onClick={resetAnswer}><RotateCcw size={14} /> مسح الإجابة</button></div>
            <div className="speaking-controls">
              <button type="button" className={`speaking-record ${recording ? "recording" : ""}`} onClick={toggleRecording} aria-pressed={recording}>
                <Mic size={17} /> {recording ? "إيقاف التسجيل" : "أجب بصوتك"}
              </button>
              <button type="submit" className="speaking-evaluate" disabled={evaluating || !answer.trim() || !selectedProvider}>
                {evaluating ? <><LoaderCircle size={17} className="speaking-spinner" /> جارٍ التقييم...</> : <><Sparkles size={17} /> قيّم إجابتي</>}
              </button>
            </div>
          </form>

          {(error || providers.length === 0 && !loadingProviders) && <div className="speaking-error" role="alert">{error || "لم يتم إعداد مزوّد AI بعد."} {providers.length === 0 && !loadingProviders && <button type="button" onClick={onOpenProviders}>إعداد مزوّد</button>}</div>}
          {feedback && <section className="speaking-feedback" aria-live="polite"><div className="speaking-feedback-heading"><h3><CheckCircle2 size={19} /> ملاحظات المدرّب</h3><button type="button" disabled={speaking || preparingSpeech} onClick={() => void speakFeedback()}>{preparingSpeech ? <LoaderCircle size={15} className="speaking-spinner" /> : <Volume2 size={15} />} {preparingSpeech ? "جارٍ تشكيل النص..." : "استمع للملاحظات مُشكّلة"}</button></div><div className="speaking-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{feedback}</ReactMarkdown></div></section>}

          <div className="speaking-question-nav">
            <button type="button" onClick={() => changeQuestion(-1)}><ArrowRight size={16} /> السؤال السابق</button>
            <button type="button" onClick={() => changeQuestion(1)}>السؤال التالي <ArrowLeft size={16} /></button>
          </div>
        </main>
        <aside className="speaking-side-card">
          <div className="speaking-side-icon"><Play size={18} /></div>
          <h3>طريقة التدريب</h3>
          <ol>
            <li><span>1</span><p>اقرأ السؤال أو استمع إليه.</p></li>
            <li><span>2</span><p>سجّل إجابتك أو اكتبها بالإنجليزية.</p></li>
            <li><span>3</span><p>اطلب التقييم وراجع الملاحظات قبل المحاولة التالية.</p></li>
          </ol>
          <div className="speaking-side-tip"><strong>تذكير</strong><p>هذا تدريب تعليمي غير رسمي. تقدير النطاق تقريبي ولا يحل محل تقييم ممتحن IELTS.</p></div>
        </aside>
      </div>
    </section>
  );
}
