import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Bot,
  Cable,
  Check,
  CircuitBoard,
  Code2,
  Cpu,
  ExternalLink,
  HardDriveDownload,
  Library,
  LoaderCircle,
  RefreshCw,
  Search,
  Upload,
  Zap,
} from "lucide-react";
import { API_BASE, apiFetch } from "./api";
import { useAuth } from "./authContext";
import "./MicrocontrollerStudio.css";

type BrowserSerialPort = {
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
};

declare global {
  interface Navigator {
    serial?: { requestPort: () => Promise<BrowserSerialPort> };
  }
}

const ACTIVE_PROJECT_KEY = "taskflow-programming-active-v1";
const SKETCH_PATH = "firmware/firmware.ino";
const STARTER_SKETCH = `void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
}
`;

const PLATFORMS = [
  { label: "Arduino AVR (Uno / Mega / Nano)", id: "arduino:avr", urls: [] },
  { label: "ESP32", id: "esp32:esp32", urls: ["https://espressif.github.io/arduino-esp32/package_esp32_index.json"] },
  { label: "ESP8266", id: "esp8266:esp8266", urls: ["https://arduino.esp8266.com/stable/package_esp8266com_index.json"] },
  { label: "Raspberry Pi Pico / RP2040", id: "rp2040:rp2040", urls: ["https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json"] },
] as const;

type ProgrammingProject = { id: string; name: string; files: Record<string, string> };
type Action = "status" | "boards" | "cores" | "libraries" | "search-cores" | "search-libraries" |
  "update-index" | "install-core" | "install-library" | "compile" | "upload";
type Result = { exit_code?: number; output?: string; timed_out?: boolean; available?: boolean; install_url?: string };
type BoardChoice = { fqbn: string; name: string; port?: string };

function validProject(value: unknown): value is ProgrammingProject {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    "id" in value && typeof value.id === "string" && /^[a-f0-9]{32}$/.test(value.id) &&
    "name" in value && typeof value.name === "string" &&
    "files" in value && value.files !== null && typeof value.files === "object" &&
    !Array.isArray(value.files) && Object.values(value.files).every((item) => typeof item === "string"));
}

function projectStorageKey(accountId: string) {
  return `taskflow-microcontroller-project-v1:${accountId}`;
}

function ensureActiveProject(accountId: string): ProgrammingProject {
  const key = projectStorageKey(accountId);
  const saved = localStorage.getItem(key);
  let project: ProgrammingProject | undefined;
  if (saved) {
    try {
      const parsed: unknown = JSON.parse(saved);
      if (validProject(parsed)) project = parsed;
    } catch {
      project = undefined;
    }
  }
  if (!project) {
    project = {
      id: crypto.randomUUID().replaceAll("-", ""),
      name: "مشروع المتحكم الدقيق",
      files: { [SKETCH_PATH]: STARTER_SKETCH },
    };
  } else if (!project.files[SKETCH_PATH]) {
    project = { ...project, files: { ...project.files, [SKETCH_PATH]: STARTER_SKETCH } };
  }
  localStorage.setItem(key, JSON.stringify(project));
  localStorage.setItem(ACTIVE_PROJECT_KEY, project.id);
  return project;
}

function parseBoards(output: string): BoardChoice[] {
  try {
    const data: unknown = JSON.parse(output);
    if (!data || typeof data !== "object" || !("detected_ports" in data) || !Array.isArray(data.detected_ports)) return [];
    return data.detected_ports.flatMap((entry): BoardChoice[] => {
      if (!entry || typeof entry !== "object" || !("port" in entry) || !entry.port ||
        typeof entry.port !== "object" || !("address" in entry.port) || typeof entry.port.address !== "string" ||
        !("matching_boards" in entry) || !Array.isArray(entry.matching_boards)) return [];
      return entry.matching_boards.flatMap((board): BoardChoice[] => {
        if (!board || typeof board !== "object" || !("fqbn" in board) || typeof board.fqbn !== "string") return [];
        return [{
          fqbn: board.fqbn,
          name: "name" in board && typeof board.name === "string" ? board.name : board.fqbn,
          port: entry.port.address,
        }];
      });
    });
  } catch {
    return [];
  }
}

function readWorkspaceFiles(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || !("files" in value) || !Array.isArray(value.files)) {
    throw new Error("استجابة مساحة المشروع غير صالحة.");
  }
  return Object.fromEntries(value.files.flatMap((file): Array<[string, string]> =>
    file && typeof file === "object" && "path" in file && typeof file.path === "string" &&
      "content" in file && typeof file.content === "string"
      ? [[file.path, file.content]]
      : []));
}

function detailFrom(value: unknown, fallback: string): string {
  return value && typeof value === "object" && "detail" in value && typeof value.detail === "string"
    ? value.detail
    : fallback;
}

function parseActionResult(value: unknown): Result {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("أعاد Arduino CLI استجابة غير صالحة.");
  }
  const result: Result = {};
  if ("exit_code" in value && typeof value.exit_code === "number") result.exit_code = value.exit_code;
  if ("output" in value && typeof value.output === "string") result.output = value.output;
  if ("timed_out" in value && typeof value.timed_out === "boolean") result.timed_out = value.timed_out;
  if ("available" in value && typeof value.available === "boolean") result.available = value.available;
  if ("install_url" in value && typeof value.install_url === "string") result.install_url = value.install_url;
  return result;
}

export default function MicrocontrollerStudio({ onOpenAgent }: { onOpenAgent: () => void }) {
  const { user, status: authStatus } = useAuth();
  const accountId = user?.id ?? "local";
  const hardwareAllowed = Boolean(authStatus && (
    !authStatus.multi_user_enabled || user?.role === "admin"
  ));
  const [projectId, setProjectId] = useState("");
  const [sketch, setSketch] = useState(STARTER_SKETCH);
  const [fqbn, setFqbn] = useState("");
  const [port, setPort] = useState("");
  const [query, setQuery] = useState("");
  const [platformQuery, setPlatformQuery] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [serialConnected, setSerialConnected] = useState(false);
  const [serialText, setSerialText] = useState("");
  const [serialInput, setSerialInput] = useState("");
  const [serialBusy, setSerialBusy] = useState(false);
  const [serialBaudRate, setSerialBaudRate] = useState("115200");
  const [platformId, setPlatformId] = useState<(typeof PLATFORMS)[number]["id"]>("arduino:avr");
  const [available, setAvailable] = useState<boolean | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [busy, setBusy] = useState<Action | "save" | "launch" | "">("");
  const [output, setOutput] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [boards, setBoards] = useState<BoardChoice[]>([]);
  const serialPortRef = useRef<BrowserSerialPort | null>(null);
  const serialReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const serialTaskRef = useRef<Promise<void> | null>(null);
  const serialClosingRef = useRef(false);

  const selectedPlatform = useMemo(() => PLATFORMS.find((item) => item.id === platformId) ?? PLATFORMS[0], [platformId]);

  const requestAction = useCallback(async (action: Action, extras: Record<string, unknown> = {}): Promise<Result> => {
    const response = await apiFetch(`${API_BASE}/api/microcontrollers/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extras }),
    });
    const body: unknown = await response.json();
    if (!response.ok) throw new Error(detailFrom(body, `فشل طلب Arduino CLI (${response.status}).`));
    return parseActionResult(body);
  }, []);

  async function runAction(action: Action, extras: Record<string, unknown> = {}) {
    setBusy(action);
    setError("");
    setNotice("");
    try {
      const result = await requestAction(action, {
        ...(projectId ? { project_id: projectId } : {}),
        ...(action === "compile" || action === "upload"
          ? { fqbn, port, files: [{ path: SKETCH_PATH, content: sketch }] }
          : {}),
        ...extras,
      });
      if (action === "status") {
        setAvailable(result.available === true);
        setOutput(result.output ?? "");
        if (!result.available && result.install_url) {
          setNotice(`ثبّت Arduino CLI من الموقع الرسمي ثم أعد تشغيل TaskFlow. ${result.install_url}`);
        }
      } else {
        const successful = result.exit_code === 0;
        setOutput(result.output || (successful ? "اكتمل الأمر دون إخراج." : "لم يُرجع الأمر تفاصيل."));
        if (result.timed_out) setNotice("انتهت مدة الأمر؛ راجع المخرجات إن كان الإجراء لا يزال يعمل على البورد.");
        if (action === "boards" && result.output) {
          const foundBoards = parseBoards(result.output);
          setBoards(foundBoards);
          if (!port && foundBoards[0]?.port) setPort(foundBoards[0].port);
          if (!fqbn && foundBoards[0]?.fqbn) setFqbn(foundBoards[0].fqbn);
        }
        if (successful) setNotice("اكتمل الأمر بنجاح.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر تنفيذ أمر المتحكم.");
    } finally {
      setBusy("");
    }
  }

  const prepareWorkspace = useCallback(async () => {
    const project = ensureActiveProject(accountId);
    const initialFile = { path: SKETCH_PATH, content: project.files[SKETCH_PATH] ?? STARTER_SKETCH };
    const opened = await apiFetch(`${API_BASE}/api/programming/workspace`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: project.id, files: [initialFile] }),
    });
    const openedBody: unknown = await opened.json();
    if (!opened.ok) throw new Error(detailFrom(openedBody, "تعذّر تجهيز مساحة Firmware."));
    let workspaceFiles = readWorkspaceFiles(openedBody);
    if (!workspaceFiles[SKETCH_PATH]) {
      const initialized = await apiFetch(`${API_BASE}/api/programming/workspace`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: project.id, files: [initialFile] }),
      });
      const initializedBody: unknown = await initialized.json();
      if (!initialized.ok) throw new Error(detailFrom(initializedBody, "تعذّر إنشاء ملف Firmware."));
      workspaceFiles = { ...workspaceFiles, [SKETCH_PATH]: initialFile.content };
    }
    const status = await requestAction("status", { project_id: project.id });
    const currentProject = {
      ...project,
      files: { ...project.files, [SKETCH_PATH]: workspaceFiles[SKETCH_PATH] },
    };
    localStorage.setItem(projectStorageKey(accountId), JSON.stringify(currentProject));
    return { project: currentProject, sketch: workspaceFiles[SKETCH_PATH], status };
  }, [accountId, requestAction]);

  useEffect(() => {
    let active = true;
    void prepareWorkspace().then(({ project, sketch: savedSketch, status }) => {
      if (!active) return;
      setProjectId(project.id);
      setSketch(savedSketch);
      setAvailable(status.available === true);
      setOutput(status.output ?? "");
      if (status.available === false && status.install_url) {
        setNotice(`ثبّت Arduino CLI من الموقع الرسمي ثم أعد تشغيل TaskFlow. ${status.install_url}`);
      }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "تعذّر تجهيز مساحة Firmware.");
    });
    return () => { active = false; };
  }, [prepareWorkspace]);

  async function readSerial(portHandle: BrowserSerialPort) {
    const stream = portHandle.readable;
    if (!stream) {
      setError("البورد لا يوفّر قناة Serial للقراءة.");
      const activePort = serialPortRef.current;
      serialPortRef.current = null;
      setSerialConnected(false);
      if (activePort) await activePort.close();
      return;
    }
    const reader = stream.getReader();
    serialReaderRef.current = reader;
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          setSerialText((current) => `${current}${decoder.decode(value, { stream: true })}`.slice(-30_000));
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? `انقطع Serial Monitor: ${reason.message}` : "انقطع Serial Monitor.");
    } finally {
      reader.releaseLock();
      if (serialReaderRef.current === reader) {
        serialReaderRef.current = null;
        if (!serialClosingRef.current) {
          const endedPort = serialPortRef.current;
          serialPortRef.current = null;
          setSerialConnected(false);
          if (endedPort) await endedPort.close();
        }
      }
    }
  }

  async function connectSerial() {
    setError("");
    const serialApi = navigator.serial;
    if (!serialApi) {
      setError("Serial Monitor عبر المتصفح يحتاج Chrome أو Edge حديثًا وعلى localhost.");
      return;
    }
    setSerialBusy(true);
    try {
      const selectedPort = await serialApi.requestPort();
      await selectedPort.open({ baudRate: Number(serialBaudRate) });
      serialClosingRef.current = false;
      serialPortRef.current = selectedPort;
      setSerialText("");
      setSerialConnected(true);
      serialTaskRef.current = readSerial(selectedPort);
      void serialTaskRef.current.catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : "تعذّر بدء Serial Monitor.");
        setSerialConnected(false);
      });
    } catch (reason) {
      if (serialPortRef.current) {
        await serialPortRef.current.close();
        serialPortRef.current = null;
      }
      setError(reason instanceof Error ? reason.message : "تعذّر فتح منفذ Serial.");
    } finally {
      setSerialBusy(false);
    }
  }

  const disconnectSerial = useCallback(async () => {
    serialClosingRef.current = true;
    try {
      const reader = serialReaderRef.current;
      if (reader) await reader.cancel();
      if (serialTaskRef.current) await serialTaskRef.current;
      const activePort = serialPortRef.current;
      if (activePort) await activePort.close();
      serialPortRef.current = null;
      serialTaskRef.current = null;
      setSerialConnected(false);
    } finally {
      serialClosingRef.current = false;
    }
  }, []);

  async function sendSerialInput(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const activePort = serialPortRef.current;
    if (!activePort?.writable || !serialInput) return;
    setSerialBusy(true);
    setError("");
    const writer = activePort.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(`${serialInput}\n`));
      setSerialInput("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر إرسال البيانات التسلسلية.");
    } finally {
      writer.releaseLock();
      setSerialBusy(false);
    }
  }

  useEffect(() => () => {
    void disconnectSerial().catch((reason: unknown) => {
      console.error("Could not close the microcontroller serial connection.", reason);
    });
  }, [disconnectSerial]);

  async function saveSketch() {
    if (!projectId) return;
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_BASE}/api/programming/workspace`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, files: [{ path: SKETCH_PATH, content: sketch }] }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(detailFrom(body, "تعذّر حفظ ملف Firmware."));
      const saved: unknown = JSON.parse(localStorage.getItem(projectStorageKey(accountId)) ?? "null");
      if (validProject(saved) && saved.id === projectId) {
        localStorage.setItem(projectStorageKey(accountId), JSON.stringify({
          ...saved,
          files: { ...saved.files, [SKETCH_PATH]: sketch },
        }));
      }
      setNotice("تم حفظ firmware/firmware.ino داخل مساحة TF CODE.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر حفظ ملف Firmware.");
    } finally {
      setBusy("");
    }
  }

  async function openInTfCode() {
    if (!projectId) return;
    setBusy("launch");
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_BASE}/api/programming/launch-vscode/${encodeURIComponent(projectId)}`, {
        method: "POST",
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(detailFrom(body, "تعذّر فتح مشروع Firmware في TF CODE."));
      if (!body || typeof body !== "object" || !("launched" in body) || body.launched !== true) {
        throw new Error("لم يؤكد TF CODE فتح مساحة Firmware.");
      }
      setNotice("تم فتح مساحة Firmware نفسها في TF CODE.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر فتح مشروع Firmware في TF CODE.");
    } finally {
      setBusy("");
    }
  }

  async function askAiToEdit() {
    setAiBusy(true);
    setError("");
    let installedCores = "Arduino CLI غير مثبت أو غير متاح.";
    let installedLibraries = "Arduino CLI غير مثبت أو غير متاح.";
    try {
      if (available && hardwareAllowed) {
        const [cores, libraries] = await Promise.all([
          requestAction("cores"),
          requestAction("libraries"),
        ]);
        if (cores.exit_code !== 0 || libraries.exit_code !== 0) {
          throw new Error("تعذّر قراءة المنصات والمكتبات المثبتة قبل إرسال سياق Firmware إلى AI.");
        }
        installedCores = cores.output?.slice(0, 8_000) || "لم تُثبت منصات بعد.";
        installedLibraries = libraries.output?.slice(0, 12_000) || "لم تُثبت مكتبات بعد.";
      }
    } catch (reason) {
      setAiBusy(false);
      setError(reason instanceof Error ? reason.message : "تعذّر تجهيز سياق Firmware للذكاء الاصطناعي.");
      return;
    }
    const prompt = [
      "أنت مهندس Firmware متمرس. عدّل مشروع Arduino التالي مع الحفاظ على توافقه مع البورد والمكتبات المحددة.",
      `البورد FQBN: ${fqbn || "لم يتم تحديده بعد"}.`,
      `المنصات المثبتة:\n${installedCores}`,
      `المكتبات المثبتة:\n${installedLibraries}`,
      "أعد التغييرات كإجراء taskflow-actions صالح يستخدم code.write_file للمسار firmware/firmware.ino فقط، ولا تشغّل أوامر طرفية أو ترفع البرنامج إلى البورد.",
      "اشرح باختصار التوصيلات المطلوبة وافتراضات الأرجل، ولا تخترع API لمكتبة غير موثقة.",
      "\nالملف الحالي:\n```cpp\n",
      sketch,
      "\n```",
    ].join("\n");
    sessionStorage.setItem("taskflow-ai-chat-initial-prompt-v1", prompt);
    sessionStorage.setItem("taskflow-ai-chat-next-mode-v1", "code");
    setAiBusy(false);
    onOpenAgent();
  }

  const canBuild = available === true && !busy && hardwareAllowed;

  return (
    <main className="microcontroller-studio" dir="rtl">
      <header className="microcontroller-header">
        <div className="microcontroller-title">
          <span className="microcontroller-mark"><Cpu size={23} /></span>
          <div>
            <p className="microcontroller-eyebrow">AI TASKFLOW · EMBEDDED</p>
            <h1>استوديو المتحكمات الدقيقة</h1>
            <p>اكتب Firmware بمساعدة AI، ثبّت منصات Arduino ومكتباتها، ثم ابنِ وارفع البرنامج محليًا.</p>
          </div>
        </div>
        <button className="microcontroller-ai-button" type="button" onClick={() => void askAiToEdit()} disabled={!projectId || aiBusy}>
          {aiBusy ? <LoaderCircle className="microcontroller-spin" size={17} /> : <Bot size={17} />} اطلب تعديل الكود من AI
        </button>
      </header>

      {available === false && (
        <section className="microcontroller-alert" role="status">
          <HardDriveDownload size={19} />
          <div><strong>Arduino CLI غير مثبت</strong><p>ثبّت الأداة الرسمية ثم أعد تشغيل TaskFlow؛ الإعدادات والمكتبات ستديرها الواجهة محليًا.</p></div>
          <a href="https://arduino.github.io/arduino-cli/latest/installation/" target="_blank" rel="noreferrer">دليل التثبيت <ExternalLink size={14} /></a>
        </section>
      )}
      {!hardwareAllowed && (
        <p className="microcontroller-alert" role="status">إدارة البوردات والرفع والتعامل مع المنافذ متاحة لمسؤول الجهاز فقط عند تفعيل تعدد الحسابات.</p>
      )}
      {available === null && <p className="microcontroller-muted" role="status">جارٍ فحص Arduino CLI وتجهيز المشروع...</p>}
      {error && <p className="microcontroller-error" role="alert">{error}</p>}
      {notice && <p className="microcontroller-notice" role="status">{notice}</p>}

      <div className="microcontroller-grid">
        <section className="microcontroller-editor">
          <div className="microcontroller-section-heading">
            <div><CircuitBoard size={18} /><h2>Firmware</h2></div>
            <div className="microcontroller-editor-actions">
              <button type="button" onClick={() => void openInTfCode()} disabled={!projectId || !hardwareAllowed || Boolean(busy)}>
                {busy === "launch" ? <LoaderCircle className="microcontroller-spin" size={15} /> : <Code2 size={15} />} فتح TF CODE
              </button>
              <button type="button" onClick={() => void saveSketch()} disabled={!projectId || Boolean(busy)}>
                {busy === "save" ? <LoaderCircle className="microcontroller-spin" size={15} /> : <Check size={15} />} حفظ
              </button>
              <button className="primary" type="button" onClick={() => void runAction("compile")} disabled={!canBuild || !fqbn}>
                {busy === "compile" ? <LoaderCircle className="microcontroller-spin" size={15} /> : <Zap size={15} />} تحقق وبناء
              </button>
            </div>
          </div>
          <div className="microcontroller-sketch-path">firmware/firmware.ino · محفوظة في مساحة TF CODE</div>
          <textarea
            className="microcontroller-code"
            aria-label="كود Firmware"
            spellCheck={false}
            value={sketch}
            onChange={(event) => setSketch(event.target.value)}
          />
          <p className="microcontroller-hint">وضع المراجعة: البناء والرفع وتثبيت أي حزمة لا تبدأ إلا عند ضغط الزر الخاص بها.</p>
        </section>

        <aside className="microcontroller-sidebar">
          <section className="microcontroller-card">
            <div className="microcontroller-section-heading"><div><Cable size={17} /><h2>البورد والمنفذ</h2></div></div>
            <label>البورد (FQBN)<input value={fqbn} onChange={(event) => setFqbn(event.target.value)} placeholder="arduino:avr:uno" dir="ltr" /></label>
            {boards.length > 0 && (
              <label>البوردات المكتشفة
                <select value="" onChange={(event) => {
                  const board = boards[Number(event.target.value)];
                  if (board) { setFqbn(board.fqbn); if (board.port) setPort(board.port); }
                }}>
                  <option value="">اختر بوردًا مكتشفًا...</option>
                  {boards.map((board, index) => <option value={index} key={`${board.fqbn}-${board.port}`}>{board.name} · {board.port}</option>)}
                </select>
              </label>
            )}
            <label>المنفذ التسلسلي (COM أو /dev/...)<input value={port} onChange={(event) => setPort(event.target.value)} placeholder="COM3" dir="ltr" /></label>
            <div className="microcontroller-inline-actions">
              <button type="button" disabled={!canBuild} onClick={() => void runAction("boards")}><RefreshCw size={14} /> اكتشاف المنافذ</button>
              <button className="primary" type="button" disabled={!canBuild || !fqbn || !port} onClick={() => void runAction("upload")} >
                {busy === "upload" ? <LoaderCircle className="microcontroller-spin" size={14} /> : <Upload size={14} />} رفع إلى البورد
              </button>
            </div>
            <label>سرعة Serial Monitor<select value={serialBaudRate} onChange={(event) => setSerialBaudRate(event.target.value)} dir="ltr">
              {[9600, 19200, 38400, 57600, 115200, 230400].map((rate) => <option key={rate}>{rate}</option>)}
            </select></label>
            <button type="button" disabled={serialBusy || !hardwareAllowed} onClick={() => {
              if (serialConnected) {
                void disconnectSerial().catch((reason: unknown) => setError(
                  reason instanceof Error ? reason.message : "تعذّر إغلاق منفذ Serial.",
                ));
              } else {
                void connectSerial();
              }
            }}>
              {serialBusy ? <LoaderCircle className="microcontroller-spin" size={14} /> : <Cable size={14} />}
              {serialConnected ? "قطع Serial Monitor" : "فتح Serial Monitor"}
            </button>
            <div className="microcontroller-serial-output" aria-live="polite">
              {serialText || "اختر المنفذ في نافذة المتصفح لقراءة وإرسال البيانات التسلسلية مباشرة."}
            </div>
            <form className="microcontroller-search" onSubmit={(event) => void sendSerialInput(event)}>
              <input value={serialInput} onChange={(event) => setSerialInput(event.target.value)} disabled={!hardwareAllowed || !serialConnected || serialBusy} placeholder="أرسل سطرًا إلى البورد..." aria-label="إرسال بيانات Serial" />
              <button type="submit" disabled={!hardwareAllowed || !serialConnected || serialBusy || !serialInput}><Upload size={14} /> إرسال</button>
            </form>
            <small className="microcontroller-hint">المراقبة تستخدم Web Serial في Chrome/Edge على localhost؛ اقطع الاتصال قبل الرفع إلى المنفذ نفسه.</small>
          </section>

          <section className="microcontroller-card">
            <div className="microcontroller-section-heading"><div><HardDriveDownload size={17} /><h2>منصات البورد</h2></div></div>
            <form className="microcontroller-search" onSubmit={(event) => {
              event.preventDefault();
              void runAction("search-cores", { query: platformQuery, additional_urls: selectedPlatform.urls });
            }}>
              <input value={platformQuery} onChange={(event) => setPlatformQuery(event.target.value)} placeholder="ابحث عن منصة أخرى..." aria-label="البحث عن منصة بورد" />
              <button type="submit" disabled={!canBuild || platformQuery.trim().length < 2}><Search size={15} /> بحث</button>
            </form>
            <label>المنصة<select value={platformId} onChange={(event) => {
              const platform = PLATFORMS.find((item) => item.id === event.target.value);
              if (platform) setPlatformId(platform.id);
            }}>
              {PLATFORMS.map((platform) => <option value={platform.id} key={platform.id}>{platform.label}</option>)}
            </select></label>
            <div className="microcontroller-inline-actions">
              <button type="button" disabled={!canBuild} onClick={() => void runAction("cores")}><Search size={14} /> عرض المثبت</button>
              <button type="button" disabled={!canBuild} onClick={() => void runAction("update-index", {
                additional_urls: selectedPlatform.urls,
              })}><RefreshCw size={14} /> تحديث الفهارس</button>
              <button className="primary" type="button" disabled={!canBuild || Boolean(busy)} onClick={() => void runAction("install-core", {
                identifier: selectedPlatform.id,
                additional_urls: selectedPlatform.urls,
              })}>
                {busy === "install-core" ? <LoaderCircle className="microcontroller-spin" size={14} /> : <HardDriveDownload size={14} />} تثبيت المنصة
              </button>
            </div>
          </section>

          <section className="microcontroller-card">
            <div className="microcontroller-section-heading"><div><Library size={17} /><h2>مكتبات Arduino</h2></div></div>
            <form className="microcontroller-search" onSubmit={(event) => { event.preventDefault(); void runAction("search-libraries", { query }); }}>
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ابحث عن مكتبة..." aria-label="البحث عن مكتبة" />
              <button type="submit" disabled={!canBuild || query.trim().length < 2}><Search size={15} /> بحث</button>
            </form>
            <label>اسم المكتبة أو معرّفها<input value={identifier} onChange={(event) => setIdentifier(event.target.value)} placeholder="Adafruit SSD1306" /></label>
            <button className="primary" type="button" disabled={!canBuild || !identifier.trim()} onClick={() => void runAction("install-library", { identifier: identifier.trim() })}>
              {busy === "install-library" ? <LoaderCircle className="microcontroller-spin" size={14} /> : <Library size={14} />} تثبيت المكتبة
            </button>
            <button type="button" disabled={!canBuild} onClick={() => void runAction("libraries")}><Check size={14} /> عرض المكتبات المثبتة</button>
          </section>
        </aside>
      </div>

      <section className="microcontroller-output" aria-live="polite">
        <div className="microcontroller-section-heading">
          <div><Zap size={17} /><h2>مخرجات Arduino CLI</h2></div>
          {busy && <span><LoaderCircle className="microcontroller-spin" size={14} /> الأمر قيد التنفيذ...</span>}
        </div>
        <pre dir="ltr">{output || "سيظهر هنا ناتج البناء واكتشاف البوردات وإدارة المكتبات."}</pre>
      </section>
    </main>
  );
}
