import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  Bot,
  Cable,
  Check,
  CircuitBoard,
  Cpu,
  ExternalLink,
  FileCode2,
  FileDown,
  FilePlus2,
  HardDriveDownload,
  Library,
  LoaderCircle,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Upload,
  Zap,
} from "lucide-react";
import CodeMirror from "@uiw/react-codemirror";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cpp } from "@codemirror/lang-cpp";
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

const BOARD_OPTIONS = [
  { label: "Arduino Uno", fqbn: "arduino:avr:uno" },
  { label: "Arduino Nano", fqbn: "arduino:avr:nano" },
  { label: "Arduino Mega 2560", fqbn: "arduino:avr:mega" },
  { label: "ESP32 Dev Module", fqbn: "esp32:esp32:esp32" },
  { label: "ESP32-C3 Dev Module", fqbn: "esp32:esp32:esp32c3" },
  { label: "ESP8266 NodeMCU", fqbn: "esp8266:esp8266:nodemcuv2" },
  { label: "Raspberry Pi Pico", fqbn: "rp2040:rp2040:rpipico" },
] as const;

const RECOMMENDED_LIBRARIES = [
  { name: "DHT sensor library", purpose: "حساسات الحرارة والرطوبة DHT11 وDHT22" },
  { name: "Adafruit Unified Sensor", purpose: "طبقة موحدة لعدد كبير من الحساسات" },
  { name: "Adafruit SSD1306", purpose: "شاشات OLED من نوع SSD1306" },
  { name: "Adafruit GFX Library", purpose: "رسومات ونصوص لشاشات Arduino" },
  { name: "ArduinoJson", purpose: "قراءة وكتابة بيانات JSON" },
  { name: "OneWire", purpose: "حساسات وأجهزة ناقل OneWire" },
  { name: "DallasTemperature", purpose: "حساسات الحرارة DS18B20" },
  { name: "LiquidCrystal I2C", purpose: "شاشات LCD عبر I2C" },
  { name: "MFRC522", purpose: "قارئ RFID RC522" },
  { name: "PubSubClient", purpose: "اتصال MQTT للأجهزة المتصلة" },
  { name: "FastLED", purpose: "شرائط LED القابلة للبرمجة" },
  { name: "IRremote", purpose: "إرسال واستقبال الأشعة تحت الحمراء" },
  { name: "U8g2", purpose: "دعم واسع لشاشات OLED وLCD" },
  { name: "AccelStepper", purpose: "التحكم في محركات Stepper" },
];

type MicrocontrollerProject = { id: string; name: string; files: Record<string, string> };
type ProjectCollection = { activeId: string; projects: MicrocontrollerProject[] };
type AiProvider = { id: string; name: string; model: string; is_default: boolean };
type AiProposal = { code: string; explanation: string };
type Action = "status" | "boards" | "cores" | "libraries" | "search-cores" | "search-libraries" |
  "installation-location" | "set-install-location" | "check-platform" |
  "update-index" | "install-core" | "install-library" | "compile" | "upload" | "erase-flash" |
  "terminal" | "terminal-status";
type Result = {
  exit_code?: number;
  output?: string;
  timed_out?: boolean;
  available?: boolean;
  auto_installed?: boolean;
  auto_install_allowed?: boolean;
  version?: string;
  install_url?: string;
  location?: string;
  location_selected?: boolean;
  cancelled?: boolean;
  core?: string;
  core_installed?: boolean;
  missing_core?: boolean;
  upload_confirmed?: boolean;
  build_artifacts?: string[];
  libraries?: LibraryChoice[];
};
type BoardChoice = { fqbn?: string; name: string; port: string; protocol: string };
type LibraryChoice = { name: string; version: string; author: string; sentence: string; architectures: string };
const SERIAL_PORT_PATTERN = /^(?:COM[1-9][0-9]*|\/dev\/(?:tty|cu)\.[A-Za-z0-9._-]+|\/dev\/(?:ttyUSB|ttyACM)[0-9]+)$/i;

function platformUrls(fqbn: string) {
  const platformId = fqbn.split(":").slice(0, 2).join(":");
  if (platformId === "esp32:esp32") return ["https://espressif.github.io/arduino-esp32/package_esp32_index.json"];
  if (platformId === "esp8266:esp8266") return ["https://arduino.esp8266.com/stable/package_esp8266com_index.json"];
  if (platformId === "rp2040:rp2040") return ["https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json"];
  return [];
}

function parseLibraryResults(value: unknown): LibraryChoice[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): LibraryChoice[] => {
    if (!entry || typeof entry !== "object" || !("name" in entry) || typeof entry.name !== "string") return [];
    return [{
      name: entry.name,
      version: "version" in entry && typeof entry.version === "string" ? entry.version : "",
      author: "author" in entry && typeof entry.author === "string" ? entry.author : "",
      sentence: "sentence" in entry && typeof entry.sentence === "string" ? entry.sentence : "",
      architectures: "architectures" in entry && typeof entry.architectures === "string" ? entry.architectures : "",
    }];
  });
}

function libraryWorksWithBoard(library: LibraryChoice, selectedFqbn: string) {
  if (!library.architectures) return true;
  const architecture = fqbnArchitecture(library.architectures);
  const [packageId, architectureId] = selectedFqbn.split(":");
  const boardArchitecture = packageId === "arduino" && architectureId === "avr" ? "avr" : packageId;
  return architecture.includes("*") || architecture.includes(boardArchitecture);
}

function formatElapsed(totalSeconds: number) {
  const safe = Math.max(0, totalSeconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return hours > 0
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function fqbnArchitecture(architectures: string) {
  return architectures.split(",").map((architecture) => architecture.trim().toLowerCase());
}

function validProject(value: unknown): value is MicrocontrollerProject {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    "id" in value && typeof value.id === "string" && /^[a-f0-9]{32}$/.test(value.id) &&
    "name" in value && typeof value.name === "string" &&
    "files" in value && value.files !== null && typeof value.files === "object" &&
    !Array.isArray(value.files) && Object.values(value.files).every((item) => typeof item === "string"));
}

function projectsStorageKey(accountId: string) {
  return `taskflow-microcontroller-projects-v1:${accountId}`;
}

function storeProjects(accountId: string, collection: ProjectCollection) {
  localStorage.setItem(projectsStorageKey(accountId), JSON.stringify(collection));
}

function ensureProjects(accountId: string): ProjectCollection {
  const saved = localStorage.getItem(projectsStorageKey(accountId));
  if (saved) {
    try {
      const parsed: unknown = JSON.parse(saved);
      if (parsed && typeof parsed === "object" && "activeId" in parsed &&
        typeof parsed.activeId === "string" && "projects" in parsed &&
        Array.isArray(parsed.projects) && parsed.projects.every(validProject)) {
        const projects = parsed.projects.map((project) => project.files[SKETCH_PATH]
          ? project
          : { ...project, files: { ...project.files, [SKETCH_PATH]: STARTER_SKETCH } });
        const activeId = projects.some((project) => project.id === parsed.activeId)
          ? parsed.activeId
          : projects[0]?.id;
        if (activeId && projects.length) {
          const collection = { activeId, projects };
          storeProjects(accountId, collection);
          return collection;
        }
      }
    } catch {
      // Invalid browser metadata is ignored and recreated from the legacy single-project record if available.
    }
  }
  const legacy = localStorage.getItem(`taskflow-microcontroller-project-v1:${accountId}`);
  if (legacy) {
    try {
      const parsed: unknown = JSON.parse(legacy);
      if (validProject(parsed)) {
        const project = parsed.files[SKETCH_PATH]
          ? parsed
          : { ...parsed, files: { ...parsed.files, [SKETCH_PATH]: STARTER_SKETCH } };
        const collection = { activeId: project.id, projects: [project] };
        storeProjects(accountId, collection);
        return collection;
      }
    } catch {
      // Fall through to a fresh project when the legacy record is malformed.
    }
  }
  const project = {
    id: crypto.randomUUID().replaceAll("-", ""),
    name: "مشروع المتحكم الدقيق",
    files: { [SKETCH_PATH]: STARTER_SKETCH },
  };
  const collection = { activeId: project.id, projects: [project] };
  storeProjects(accountId, collection);
  return collection;
}

function parseBoards(output: string): BoardChoice[] {
  try {
    const data: unknown = JSON.parse(output);
    if (!data || typeof data !== "object" || !("detected_ports" in data) || !Array.isArray(data.detected_ports)) return [];
    return data.detected_ports.flatMap((entry): BoardChoice[] => {
      if (!entry || typeof entry !== "object" || !("port" in entry) || !entry.port ||
        typeof entry.port !== "object" || !("address" in entry.port) || typeof entry.port.address !== "string") return [];
      const protocol = "protocol" in entry.port && typeof entry.port.protocol === "string" ? entry.port.protocol : "unknown";
      const matching = "matching_boards" in entry && Array.isArray(entry.matching_boards)
        ? entry.matching_boards
        : [];
      const matchingBoards = matching.flatMap((board): BoardChoice[] => {
        if (!board || typeof board !== "object" || !("fqbn" in board) || typeof board.fqbn !== "string") return [];
        return [{
          fqbn: board.fqbn,
          name: "name" in board && typeof board.name === "string" ? board.name : board.fqbn,
          port: entry.port.address,
          protocol,
        }];
      });
      return matchingBoards.length ? matchingBoards : [{
        name: protocol === "serial" ? "متحكم متصل (لم تُعرف منصته بعد)" : `جهاز متصل (${protocol})`,
        port: entry.port.address,
        protocol,
      }];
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
  if (!value || typeof value !== "object" || !("detail" in value)) return fallback;
  if (typeof value.detail === "string") return value.detail;
  if (Array.isArray(value.detail) && value.detail.some((item) =>
    item && typeof item === "object" && "loc" in item && Array.isArray(item.loc) &&
      item.loc.includes("action"))) {
    return "خادم TaskFlow يعمل بإصدار قديم لا يدعم هذه العملية. أغلق نوافذ TaskFlow المفتوحة وشغّل start-all.bat من جديد.";
  }
  return fallback;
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
  if ("auto_installed" in value && typeof value.auto_installed === "boolean") result.auto_installed = value.auto_installed;
  if ("auto_install_allowed" in value && typeof value.auto_install_allowed === "boolean") result.auto_install_allowed = value.auto_install_allowed;
  if ("version" in value && typeof value.version === "string") result.version = value.version;
  if ("install_url" in value && typeof value.install_url === "string") result.install_url = value.install_url;
  if ("location" in value && typeof value.location === "string") result.location = value.location;
  if ("location_selected" in value && typeof value.location_selected === "boolean") result.location_selected = value.location_selected;
  if ("cancelled" in value && typeof value.cancelled === "boolean") result.cancelled = value.cancelled;
  if ("core" in value && typeof value.core === "string") result.core = value.core;
  if ("core_installed" in value && typeof value.core_installed === "boolean") result.core_installed = value.core_installed;
  if ("missing_core" in value && typeof value.missing_core === "boolean") result.missing_core = value.missing_core;
  if ("upload_confirmed" in value && typeof value.upload_confirmed === "boolean") result.upload_confirmed = value.upload_confirmed;
  if ("build_artifacts" in value && Array.isArray(value.build_artifacts)) {
    result.build_artifacts = value.build_artifacts.filter((item): item is string => typeof item === "string");
  }
  if ("libraries" in value) result.libraries = parseLibraryResults(value.libraries);
  return result;
}

function parseAiProposal(reply: string): AiProposal {
  const jsonBlock = reply.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? reply;
  try {
    const parsed: unknown = JSON.parse(jsonBlock.trim());
    if (parsed && typeof parsed === "object" && "code" in parsed &&
      typeof parsed.code === "string" && parsed.code.trim()) {
      return {
        code: parsed.code,
        explanation: "explanation" in parsed && typeof parsed.explanation === "string" ? parsed.explanation : "",
      };
    }
  } catch {
    // Providers sometimes wrap valid code in a language-tagged fence instead of the requested JSON.
  }
  const codeFence = reply.match(/```(?:cpp|c\+\+|c|ino|h)?\s*\n([\s\S]*?)```/i);
  if (codeFence?.[1]?.trim()) return { code: codeFence[1].trimEnd(), explanation: "" };
  throw new Error("ردّ AI لا يحتوي اقتراح كود صالحًا للمراجعة؛ لم يتغير الملف.");
}

function isFirmwareFile(path: string) {
  return /^firmware\/[A-Za-z0-9_.-]+\.(?:ino|h|hpp|c|cc|cpp)$/i.test(path);
}

function isValidFirmwareFilename(name: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:ino|h|hpp|c|cc|cpp)$/i.test(name)) return false;
  const stem = name.split(".", 1)[0].toUpperCase();
  return !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem);
}

const EXAMPLES = [
  { name: "وميض LED", code: STARTER_SKETCH },
  { name: "قراءة Serial", code: `void setup() {\n  Serial.begin(115200);\n}\n\nvoid loop() {\n  Serial.println("Hello from TaskFlow");\n  delay(1000);\n}\n` },
  { name: "قراءة مدخل", code: `const int INPUT_PIN = 2;\n\nvoid setup() {\n  Serial.begin(115200);\n  pinMode(INPUT_PIN, INPUT_PULLUP);\n}\n\nvoid loop() {\n  Serial.println(digitalRead(INPUT_PIN));\n  delay(100);\n}\n` },
];

export default function MicrocontrollerStudio({ onOpenAgent }: { onOpenAgent?: () => void }) {
  const { user, status: authStatus } = useAuth();
  const accountId = user?.id ?? "local";
  const hardwareAllowed = Boolean(authStatus && (
    !authStatus.multi_user_enabled || user?.role === "admin"
  ));
  const [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState<MicrocontrollerProject[]>([]);
  const [newProjectName, setNewProjectName] = useState("");
  const [projectFiles, setProjectFiles] = useState<Record<string, string>>({ [SKETCH_PATH]: STARTER_SKETCH });
  const [activeFile, setActiveFile] = useState(SKETCH_PATH);
  const [newFileName, setNewFileName] = useState("");
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [providerId, setProviderId] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiProposal, setAiProposal] = useState<AiProposal | null>(null);
  const [proposalFile, setProposalFile] = useState("");
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const [fqbn, setFqbn] = useState("");
  const [port, setPort] = useState("");
  const [query, setQuery] = useState("");
  const [libraryResults, setLibraryResults] = useState<LibraryChoice[]>([]);
  const [librarySearchDone, setLibrarySearchDone] = useState(false);
  const [serialConnected, setSerialConnected] = useState(false);
  const [serialText, setSerialText] = useState("");
  const [serialInput, setSerialInput] = useState("");
  const [serialBusy, setSerialBusy] = useState(false);
  const [serialBaudRate, setSerialBaudRate] = useState("115200");
  const [available, setAvailable] = useState<boolean | null>(null);
  const [installationLocation, setInstallationLocation] = useState<{ path: string; selected: boolean } | null>(null);
  const [installationLocationInput, setInstallationLocationInput] = useState("");
  const [coreStatus, setCoreStatus] = useState<{ fqbn: string; location: string; installed: boolean } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [busy, setBusy] = useState<Action | "save" | "ai" | "launch" | "">("");
  const [buildStartedAt, setBuildStartedAt] = useState<number | null>(null);
  const [buildElapsedSeconds, setBuildElapsedSeconds] = useState(0);
  const [terminalCommand, setTerminalCommand] = useState("");
  const [terminalHistory, setTerminalHistory] = useState<string[]>([]);
  const [output, setOutput] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [boards, setBoards] = useState<BoardChoice[]>([]);
  const [discoveryError, setDiscoveryError] = useState("");
  const boardPollRef = useRef(false);
  const serialPortRef = useRef<BrowserSerialPort | null>(null);
  const serialReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const serialTaskRef = useRef<Promise<void> | null>(null);
  const serialClosingRef = useRef(false);
  const lastAutoPortRef = useRef("");
  const lastAutoFqbnRef = useRef("");

  const requestAction = useCallback(async (action: Action, extras: Record<string, unknown> = {}): Promise<Result> => {
    let response: Response;
    try {
      response = await apiFetch(`${API_BASE}/api/microcontrollers/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extras }),
      });
    } catch (reason) {
      if (reason instanceof TypeError && /fetch/i.test(reason.message)) {
        throw new Error(
          `تعذّر الاتصال بخادم TaskFlow المحلي على ${API_BASE}. أعد تحميل الصفحة وتأكد أن خدمة TaskFlow تعمل على هذا الجهاز، ثم حاول مجددًا.`,
          { cause: reason },
        );
      }
      throw reason;
    }
    const body: unknown = await response.json();
    if (!response.ok) throw new Error(detailFrom(body, `فشل طلب Arduino CLI (${response.status}).`));
    return parseActionResult(body);
  }, []);

  useEffect(() => {
    if (buildStartedAt === null) return undefined;
    const timer = window.setInterval(() => {
      setBuildElapsedSeconds(Math.max(0, Math.floor((Date.now() - buildStartedAt) / 1000)));
    }, 250);
    return () => window.clearInterval(timer);
  }, [buildStartedAt]);

  async function runAction(action: Action, extras: Record<string, unknown> = {}): Promise<Result | null> {
    setBusy(action);
    if (action === "compile" || action === "upload") {
      setBuildStartedAt(Date.now());
      setBuildElapsedSeconds(0);
    }
    setError("");
    setNotice("");
    try {
      if (action === "terminal" || action === "compile" || action === "upload") {
        const response = await apiFetch(`${API_BASE}/api/microcontrollers/run/live`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
          body: JSON.stringify({
            action,
            ...(projectId ? { project_id: projectId } : {}),
            ...(action === "compile" || action === "upload"
              ? { fqbn, port, additional_urls: platformUrls(fqbn), files: Object.entries(projectFiles).map(([path, content]) => ({ path, content })) }
              : {}),
            ...extras,
          }),
        });
        if (!response.ok) {
          const body: unknown = await response.json();
          throw new Error(detailFrom(body, `فشل تشغيل أمر المتحكم (${response.status}).`));
        }
        if (!response.body) throw new Error("المتصفح لم يدعم استقبال المخرجات الحية.");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let liveResult: Result | null = null;
        let receivedLiveLines = false;
        setOutput("");
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
            if (!dataLine) continue;
            try {
              const event = JSON.parse(dataLine.slice(6)) as { line?: string; done?: boolean; exit_code?: number; result?: unknown };
              if (typeof event.line === "string") {
                receivedLiveLines = true;
                setOutput((current) => `${current}${current && !current.endsWith("\n") ? "\n" : ""}${event.line}`.replace(/\n{3,}/g, "\n\n").slice(-120_000));
              }
              if (event.done) {
                liveResult = parseActionResult(event.result ?? { exit_code: event.exit_code ?? -1 });
              }
            } catch {
              // Ignore malformed heartbeat frames and keep the live stream usable.
            }
          }
        }
        if (!liveResult) liveResult = { exit_code: -1, output: "انقطع تيار المخرجات قبل اكتمال الأمر." };
        const result = liveResult;
        if (!receivedLiveLines) {
          setOutput(result.output || (result.exit_code === 0 ? "اكتمل الأمر دون إخراج إضافي." : "لم يكمل الأمر بنجاح."));
        }
        if (action === "upload") {
          if (result.exit_code === 0 && result.upload_confirmed === true) {
            setNotice("تم التحقق من اكتمال رفع البرنامج إلى البورد.");
          } else {
            setError("لم يُؤكد Arduino CLI اكتمال الكتابة في البورد؛ لم يُعلن الرفع ناجحًا.");
          }
        } else if (action === "compile") {
          if (result.exit_code === 0) setNotice("تم البناء بنجاح.");
          else setError("فشل البناء. راجع آخر سطور المخرجات الحية.");
        } else if (action === "terminal") {
          if (result.exit_code === 0) setNotice("انتهى أمر Arduino CLI بنجاح.");
          else setError("انتهى أمر Arduino CLI بخطأ.");
        }
        return result;
      }
      const result = await requestAction(action, {
        ...(projectId ? { project_id: projectId } : {}),
        ...extras,
      });
      if (action === "status") {
        setAvailable(result.available === true);
        setOutput(result.output ?? "");
        if (result.auto_installed) {
          setNotice(`تم تنزيل Arduino CLI والتحقق من سلامته وتثبيته تلقائيًا${result.version ? ` (${result.version})` : ""}.`);
        } else if (result.auto_install_allowed === false) {
          setNotice(`يلزم مسؤول الجهاز لبدء تنزيل Arduino CLI تلقائيًا. ${result.install_url ?? ""}`);
        } else if (!result.available && result.install_url) {
          setNotice(`لم ينجح التحقق من Arduino CLI. راجع الاتصال ثم أعد فتح القسم. ${result.install_url}`);
        }
      } else {
        const successful = result.exit_code === 0;
        setOutput(result.output || (successful ? "اكتمل الأمر دون إخراج." : "لم يُرجع الأمر تفاصيل."));
        if (result.timed_out) setNotice("انتهت مدة الأمر؛ راجع المخرجات إن كان الإجراء لا يزال يعمل على البورد.");
        if (action === "boards" && result.output) {
          const foundBoards = parseBoards(result.output);
          setBoards(foundBoards);
          if (!port && foundBoards.length === 1) setPort(foundBoards[0].port);
          if (!fqbn && foundBoards.length === 1 && foundBoards[0].fqbn) setFqbn(foundBoards[0].fqbn);
        }
        if (action === "search-libraries") {
          setLibraryResults(parseLibraryResults(result.libraries));
          setLibrarySearchDone(true);
        }
        if (action === "installation-location") {
          setInstallationLocation({ path: result.location ?? "", selected: result.location_selected === true });
          setInstallationLocationInput(result.location ?? "");
        } else if (action === "set-install-location") {
          if (result.location && result.location_selected) {
            setInstallationLocation({ path: result.location, selected: true });
            setInstallationLocationInput(result.location);
            setNotice(`تم اعتماد مجلد منصات Arduino ومكتباتها: ${result.location}`);
          }
        } else if (action === "check-platform") {
          setCoreStatus({
            fqbn,
            location: installationLocation?.path ?? "",
            installed: result.core_installed === true,
          });
          if (result.core_installed) setNotice(`منصة ${result.core ?? fqbn.split(":").slice(0, 2).join(":")} مثبتة وجاهزة.`);
          else if (result.exit_code === 0) setNotice(`منصة ${result.core ?? fqbn.split(":").slice(0, 2).join(":")} غير مثبتة. اختر مجلدًا ثم وافق على تثبيتها قبل البناء أو الرفع.`);
        } else if (action === "install-core" && successful) {
          setCoreStatus({
            fqbn,
            location: installationLocation?.path ?? "",
            installed: result.core_installed === true,
          });
          setNotice(result.core_installed
            ? `تم تثبيت منصة ${result.core} والتحقق منها.`
            : "انتهى تثبيت المنصة لكن لم يؤكد Arduino CLI جاهزيتها.");
        } else if (action === "install-core") {
          setCoreStatus({ fqbn, location: installationLocation?.path ?? "", installed: false });
          setError("تعذّر تثبيت منصة البورد. لم يبدأ البناء أو الرفع؛ راجع مخرجات Arduino CLI.");
        } else if (action === "install-library" && successful) {
          setNotice("تم تثبيت المكتبة داخل مجلد Arduino الذي اخترته.");
        } else if (action === "erase-flash" && successful) {
          setNotice("تم مسح ذاكرة ESP32 بالكامل؛ أُزيل البرنامج الثابت والإعدادات المخزّنة. يلزم رفع برنامج موثوق لاستخدام اللوحة مجددًا.");
        } else if (action === "erase-flash") {
          setError(result.timed_out
            ? "انتهت مهلة مسح الفلاش؛ قد تكون ذاكرة اللوحة ممسوحة جزئيًا. أعد توصيل اللوحة وحاول مجددًا."
            : "تعذّر مسح ذاكرة ESP32؛ راجع المخرجات وتأكد من المنفذ ووضع Boot.");
        } else if ((action as string) === "upload") {
          if (result.upload_confirmed !== true) {
            setError("لم يُؤكد Arduino CLI اكتمال الكتابة في البورد؛ لم يُعلن الرفع ناجحًا.");
          }
        } else if (successful) setNotice("اكتمل الأمر بنجاح.");
      }
      return result;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر تنفيذ أمر المتحكم.");
      return null;
    } finally {
      setBusy("");
      if (action === "compile" || action === "upload") {
        setBuildStartedAt(null);
      }
    }
  }

  async function runTerminalCommand(commandOverride?: string) {
    const command = (commandOverride ?? terminalCommand).trim();
    if (!command) {
      setError("اكتب أمر Arduino CLI أولًا أو اختر أمرًا جاهزًا.");
      return;
    }
    setTerminalHistory((current) => [command, ...current.filter((item) => item !== command)].slice(0, 10));
    const result = await runAction("terminal", { shell: "powershell", command });
    if (result) setTerminalCommand(commandOverride ? "" : terminalCommand);
  }

  const prepareWorkspace = useCallback(async () => {
    const collection = ensureProjects(accountId);
    const project = collection.projects.find((item) => item.id === collection.activeId);
    if (!project) throw new Error("تعذّر تحديد مشروع المتحكمات النشط.");
    const files = { ...project.files, [SKETCH_PATH]: project.files[SKETCH_PATH] ?? STARTER_SKETCH };
    const initialFiles = Object.entries(files).map(([path, content]) => ({ path, content }));
    const opened = await apiFetch(`${API_BASE}/api/microcontrollers/workspace`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: project.id, files: initialFiles }),
    });
    const openedBody: unknown = await opened.json();
    if (!opened.ok) throw new Error(detailFrom(openedBody, "تعذّر تجهيز مساحة Firmware."));
    let workspaceFiles = readWorkspaceFiles(openedBody);
    if (!workspaceFiles[SKETCH_PATH]) {
      const initialized = await apiFetch(`${API_BASE}/api/microcontrollers/workspace`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: project.id, files: initialFiles }),
      });
      const initializedBody: unknown = await initialized.json();
      if (!initialized.ok) throw new Error(detailFrom(initializedBody, "تعذّر إنشاء ملف Firmware."));
      workspaceFiles = { ...workspaceFiles, [SKETCH_PATH]: files[SKETCH_PATH] };
    }
    const status = await requestAction("status", { project_id: project.id });
    const currentProject = { ...project, files: workspaceFiles };
    const currentProjects = collection.projects.map((item) => item.id === project.id ? currentProject : item);
    const updatedCollection = { activeId: project.id, projects: currentProjects };
    storeProjects(accountId, updatedCollection);
    return { project: currentProject, projects: currentProjects, status };
  }, [accountId, requestAction]);

  useEffect(() => {
    let active = true;
    void prepareWorkspace().then(({ project, projects: loadedProjects, status }) => {
      if (!active) return;
      setProjectId(project.id);
      setProjects(loadedProjects);
      setProjectFiles(project.files);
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

  useEffect(() => {
    if (!hardwareAllowed || available !== true) return;
    let active = true;
    void requestAction("installation-location").then((result) => {
      if (active) {
        setInstallationLocation({ path: result.location ?? "", selected: result.location_selected === true });
        setInstallationLocationInput(result.location ?? "");
      }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "تعذّر قراءة مجلد تثبيت Arduino.");
    });
    return () => { active = false; };
  }, [available, hardwareAllowed, requestAction]);

  useEffect(() => {
    if (!fqbn || !hardwareAllowed || available !== true) return;
    let active = true;
    void requestAction("check-platform", { fqbn, additional_urls: platformUrls(fqbn) }).then((result) => {
      if (!active) return;
      setCoreStatus({
        fqbn,
        location: installationLocation?.path ?? "",
        installed: result.core_installed === true,
      });
      if (result.exit_code !== 0) {
        setError(result.output || "تعذّر التحقق من تثبيت منصة البورد.");
      } else if (result.core_installed) {
        setNotice(`منصة ${result.core} مثبتة وجاهزة.`);
      } else {
        setNotice(`منصة ${result.core} غير مثبتة. اختر مجلدًا ثم وافق على تثبيتها قبل البناء أو الرفع.`);
      }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "تعذّر التحقق من تثبيت منصة البورد.");
    });
    return () => { active = false; };
  }, [available, fqbn, hardwareAllowed, installationLocation?.path, requestAction]);

  useEffect(() => {
    let active = true;
    void apiFetch(`${API_BASE}/api/providers`).then(async (response) => {
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(detailFrom(body, "تعذّر تحميل مزوّدي AI."));
      if (!Array.isArray(body)) throw new Error("استجابة مزوّدي AI غير صالحة.");
      const availableProviders = body.filter((provider): provider is AiProvider =>
        provider && typeof provider === "object" &&
        "id" in provider && typeof provider.id === "string" &&
        "name" in provider && typeof provider.name === "string" &&
        "model" in provider && typeof provider.model === "string",
      );
      if (!active) return;
      setProviders(availableProviders);
      setProviderId(availableProviders.find((provider) => provider.is_default)?.id ?? availableProviders[0]?.id ?? "");
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "تعذّر تحميل مزوّدي AI.");
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!available || !hardwareAllowed || busy || serialConnected) return undefined;
    let active = true;
    const refreshConnectedBoards = async () => {
      if (boardPollRef.current) return;
      boardPollRef.current = true;
      try {
        const result = await requestAction("boards");
        if (!active) return;
        if (result.exit_code !== 0) {
          setDiscoveryError(result.output || "تعذّر فحص منافذ المتحكمات المتصلة.");
          return;
        }
        setDiscoveryError("");
        const detected = result.output ? parseBoards(result.output) : [];
        setBoards((current) => JSON.stringify(current) === JSON.stringify(detected) ? current : detected);
        const detectedPorts = [...new Set(detected.map((board) => board.port).filter((address) => SERIAL_PORT_PATTERN.test(address)))];
        const autoPort = detectedPorts.length === 1 ? detectedPorts[0] : "";
        setPort((current) => {
          if (current === lastAutoPortRef.current) {
            lastAutoPortRef.current = autoPort;
            return autoPort;
          }
          if (!current && autoPort) {
            lastAutoPortRef.current = autoPort;
            return autoPort;
          }
          if (current && !detectedPorts.includes(current)) return "";
          return current;
        });
        const detectedBoard = detected.find((board) => board.port === autoPort && board.fqbn);
        if (detectedBoard?.fqbn) {
          setFqbn((current) => {
            if (!current || current === lastAutoFqbnRef.current) {
              lastAutoFqbnRef.current = detectedBoard.fqbn ?? "";
              return detectedBoard.fqbn ?? current;
            }
            return current;
          });
        }
      } catch (reason) {
        if (active) setDiscoveryError(reason instanceof Error ? reason.message : "تعذّر فحص منافذ المتحكمات المتصلة.");
      } finally {
        boardPollRef.current = false;
      }
    };
    void refreshConnectedBoards();
    const timer = window.setInterval(() => void refreshConnectedBoards(), 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [available, hardwareAllowed, busy, serialConnected, requestAction]);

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

  async function openInTfCode() {
    if (!projectId || !await saveProject()) return;
    setBusy("launch");
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_BASE}/api/microcontrollers/launch-vscode/${encodeURIComponent(projectId)}`, {
        method: "POST",
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(detailFrom(body, "تعذّر فتح مشروع Firmware في TF CODE."));
      if (!body || typeof body !== "object" || Array.isArray(body) || !("launched" in body) || body.launched !== true) {
        throw new Error("لم يؤكد TF CODE فتح مساحة Firmware.");
      }
      setNotice("تم فتح مساحة Firmware نفسها في TF CODE.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر فتح مشروع Firmware في TF CODE.");
    } finally {
      setBusy("");
    }
  }
  async function saveProject(): Promise<boolean> {
    if (!projectId) return false;
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_BASE}/api/microcontrollers/workspace`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: projectId,
          files: Object.entries(projectFiles).map(([path, content]) => ({ path, content })),
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(detailFrom(body, "تعذّر حفظ ملف Firmware."));
      const updatedProjects = projects.map((project) => project.id === projectId
        ? { ...project, files: projectFiles }
        : project);
      setProjects(updatedProjects);
      storeProjects(accountId, { activeId: projectId, projects: updatedProjects });
      setNotice("تم حفظ ملفات المشروع داخل مساحة المتحكمات المستقلة.");
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر حفظ ملف Firmware.");
      return false;
    } finally {
      setBusy("");
    }
  }

  async function saveAndUpload() {
    if (!fqbn || !port) {
      setError("اختر نوع البورد والمنفذ المكتشف قبل الرفع.");
      return;
    }
    if (coreInstalled !== true) {
      setError("منصة البورد غير مؤكدة كمنصة مثبتة. تحقق من المنصة وافق على تثبيتها قبل البناء والرفع.");
      return;
    }
    if (serialConnected) {
      try {
        await disconnectSerial();
      } catch (reason) {
        setError(reason instanceof Error ? `اقطع Serial Monitor أولًا: ${reason.message}` : "تعذّر قطع Serial Monitor قبل الرفع.");
        return;
      }
    }
    if (!await saveProject()) return;
    const result = await runAction("upload");
    if (result?.exit_code === 0 && result.upload_confirmed === true) {
      setNotice("تم التحقق من اكتمال رفع البرنامج إلى البورد.");
    } else if (result) {
      setError("لم يُؤكد رفع البرنامج إلى البورد. لم يُعلن نجاح الرفع؛ راجع السطر النهائي في مخرجات Arduino CLI.");
    }
  }

  async function selectProject(nextProjectId: string) {
    const project = projects.find((item) => item.id === nextProjectId);
    if (!project || nextProjectId === projectId) return;
    if (!await saveProject()) return;
    const savedProjects = projects.map((item) => item.id === projectId
      ? { ...item, files: projectFiles }
      : item);
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const initialFiles = Object.entries(project.files).map(([path, content]) => ({ path, content }));
      const opened = await apiFetch(`${API_BASE}/api/microcontrollers/workspace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: project.id, files: initialFiles }),
      });
      const openedBody: unknown = await opened.json();
      if (!opened.ok) throw new Error(detailFrom(openedBody, "تعذّر فتح مشروع المتحكمات المحدد."));
      let workspaceFiles = readWorkspaceFiles(openedBody);
      if (!workspaceFiles[SKETCH_PATH]) {
        const initialized = await apiFetch(`${API_BASE}/api/microcontrollers/workspace`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project_id: project.id, files: initialFiles }),
        });
        const initializedBody: unknown = await initialized.json();
        if (!initialized.ok) throw new Error(detailFrom(initializedBody, "تعذّر تهيئة المشروع المحدد."));
        workspaceFiles = { ...workspaceFiles, [SKETCH_PATH]: project.files[SKETCH_PATH] ?? STARTER_SKETCH };
      }
      const openedProject = { ...project, files: workspaceFiles };
      const updatedProjects = savedProjects.map((item) => item.id === project.id ? openedProject : item);
      setProjectId(project.id);
      setProjects(updatedProjects);
      setProjectFiles(workspaceFiles);
      setActiveFile(SKETCH_PATH);
      setFqbn("");
      setPort("");
      setAiProposal(null);
      setOutput("");
      storeProjects(accountId, { activeId: project.id, projects: updatedProjects });
      setNotice(`تم فتح المشروع: ${project.name}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر فتح مشروع المتحكمات المحدد.");
    } finally {
      setBusy("");
    }
  }

  async function createProject() {
    if (!await saveProject()) return;
    const name = newProjectName.trim() || `مشروع المتحكمات ${projects.length + 1}`;
    if (name.length > 80) {
      setError("اسم المشروع لا يمكن أن يتجاوز 80 حرفًا.");
      return;
    }
    setBusy("save");
    setError("");
    setNotice("");
    const project: MicrocontrollerProject = {
      id: crypto.randomUUID().replaceAll("-", ""),
      name,
      files: { [SKETCH_PATH]: STARTER_SKETCH },
    };
    try {
      const response = await apiFetch(`${API_BASE}/api/microcontrollers/workspace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: project.id,
          files: [{ path: SKETCH_PATH, content: STARTER_SKETCH }],
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(detailFrom(body, "تعذّر إنشاء مشروع Firmware."));
      const responseFiles = readWorkspaceFiles(body);
      const workspaceFiles = { ...responseFiles, [SKETCH_PATH]: responseFiles[SKETCH_PATH] ?? STARTER_SKETCH };
      const createdProject = { ...project, files: workspaceFiles };
      const savedProjects = projects.map((item) => item.id === projectId
        ? { ...item, files: projectFiles }
        : item);
      const updatedProjects = [...savedProjects, createdProject];
      setProjects(updatedProjects);
      setProjectId(createdProject.id);
      setProjectFiles(createdProject.files);
      setActiveFile(SKETCH_PATH);
      setFqbn("");
      setPort("");
      setAiProposal(null);
      setOutput("");
      setNewProjectName("");
      storeProjects(accountId, { activeId: createdProject.id, projects: updatedProjects });
      setNotice(`تم إنشاء المشروع: ${createdProject.name}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر إنشاء مشروع Firmware.");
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
    try {
      if (!providerId) throw new Error("أضف مزوّد AI من الإعدادات أولًا.");
      const currentCode = projectFiles[activeFile] ?? "";
      const relatedCode = Object.entries(projectFiles)
        .filter(([path]) => path !== activeFile)
        .map(([path, content]) => `\n--- ${path} ---\n${content}`)
        .join("\n")
        .slice(0, 12_000);
      const prompt = [
        `البورد FQBN: ${fqbn || "غير محدد"}.`,
        `المنصات المثبتة:\n${installedCores}`,
        `المكتبات المثبتة:\n${installedLibraries}`,
        `ملفات المشروع:\n${Object.keys(projectFiles).join("\n")}`,
        `الملف المطلوب تعديله: ${activeFile}`,
        `سياق الملفات الأخرى:\n${relatedCode || "لا توجد ملفات أخرى."}`,
        `طلب المستخدم: ${aiPrompt.trim() || "راجع الملف الحالي وحسّن موثوقيته ووضوحه دون تغيير سلوكه دون داعٍ."}`,
        "أعد JSON فقط بالشكل {\"explanation\":\"ملاحظات markdown للمستخدم: طريقة الاستخدام والأمان والاختبار والخطوات التالية\",\"code\":\"محتوى الملف الكامل بعد التعديل\"}. اجعل explanation نص Markdown واضحًا ومباشرًا، ولا تُنشئ أوامر طرفية ولا ترفع أي برنامج.",
        `الكود الحالي:\n${currentCode}`,
      ].join("\n\n");
      const response = await apiFetch(`${API_BASE}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider_id: providerId,
          message: prompt,
          system_prompt: "أنت مساعد Firmware داخل محرر Arduino مستقل. اقترح كودًا فقط للمراجعة؛ لا تنفذ إجراءات ولا تدّع اختبار العتاد. لا تخترع API للمكتبات.",
          temperature: 0.2,
          max_tokens: 8_000,
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(detailFrom(body, `فشل طلب AI (${response.status}).`));
      if (!body || typeof body !== "object" || !("reply" in body) || typeof body.reply !== "string") {
        throw new Error("استجابة AI غير صالحة.");
      }
      setAiProposal(parseAiProposal(body.reply));
      setProposalFile(activeFile);
      setNotice("وصل اقتراح AI للمراجعة؛ لم يتغير الملف بعد.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر الحصول على اقتراح من AI.");
    } finally {
      setAiBusy(false);
    }
  }

  function addProjectFile() {
    const name = newFileName.trim();
    if (!isValidFirmwareFilename(name)) {
      setError("اسم الملف يجب أن ينتهي بامتداد .ino أو .h أو .hpp أو .c أو .cc أو .cpp.");
      return;
    }
    const path = `firmware/${name}`;
    if (Object.keys(projectFiles).some((existingPath) => existingPath.toLowerCase() === path.toLowerCase())) {
      setError("يوجد ملف بهذا الاسم بالفعل.");
      return;
    }
    if (Object.keys(projectFiles).length >= 60) {
      setError("يحتوي المشروع بالفعل على الحد الأقصى وهو 60 ملفًا.");
      return;
    }
    setProjectFiles((current) => ({ ...current, [path]: "" }));
    setActiveFile(path);
    setNewFileName("");
    setAiProposal(null);
    setError("");
  }

  async function importProjectFiles(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!selectedFiles.length) return;
    const validFiles = selectedFiles.filter((file) =>
      isValidFirmwareFilename(file.name) &&
      file.size <= 1_000_000,
    );
    if (validFiles.length !== selectedFiles.length) {
      setError("استورد ملفات Arduino النصية فقط (.ino/.h/.hpp/.c/.cc/.cpp) وبحجم لا يتجاوز 1 MB لكل ملف.");
      return;
    }
    if (Object.keys(projectFiles).length + validFiles.length > 60) {
      setError("استيراد هذه الملفات سيتجاوز الحد الأقصى للمشروع وهو 60 ملفًا.");
      return;
    }
    let imported: Array<readonly [string, string]>;
    try {
      imported = await Promise.all(validFiles.map(async (file) => [
        `firmware/${file.name}`,
        await file.text(),
      ] as const));
    } catch (reason) {
      setError(reason instanceof Error ? `تعذّرت قراءة الملفات المحددة: ${reason.message}` : "تعذّرت قراءة الملفات المحددة.");
      return;
    }
    const existingPaths = new Set(Object.keys(projectFiles).map((path) => path.toLowerCase()));
    const importedPaths = imported.map(([path]) => path);
    const duplicates = importedPaths.filter((path) => existingPaths.has(path.toLowerCase()));
    const duplicateNames = [...new Set([
      ...duplicates,
      ...importedPaths.filter((path, index) =>
        importedPaths.findIndex((other) => other.toLowerCase() === path.toLowerCase()) !== index),
    ])];
    if (duplicateNames.length) {
      setError(`توجد ملفات بالاسم نفسه بالفعل: ${duplicateNames.join(", ")}`);
      return;
    }
    const currentBytes = Object.values(projectFiles).reduce((total, content) => total + new TextEncoder().encode(content).length, 0);
    const importedBytes = validFiles.reduce((total, file) => total + file.size, 0);
    if (currentBytes + importedBytes > 5_000_000) {
      setError("يتجاوز حجم الملفات الحد الأقصى للمشروع وهو 5 MB.");
      return;
    }
    setProjectFiles((current) => ({ ...current, ...Object.fromEntries(imported) }));
    setActiveFile(imported[0][0]);
    setAiProposal(null);
    setNotice(`تم استيراد ${imported.length} ملفًا؛ احفظ المشروع لتثبيت التغييرات.`);
    setError("");
  }

  function downloadActiveFile() {
    const content = projectFiles[activeFile];
    if (typeof content !== "string") {
      setError("تعذّر العثور على محتوى الملف المحدد.");
      return;
    }
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    link.href = url;
    link.download = activeFile.split("/").pop() ?? "firmware.ino";
    link.click();
    URL.revokeObjectURL(url);
  }

  function applyAiProposal() {
    if (!aiProposal || !proposalFile || !(proposalFile in projectFiles)) {
      setError("تعذّر تطبيق الاقتراح على الملف الذي أُنشئ له.");
      return;
    }
    setProjectFiles((current) => ({ ...current, [proposalFile]: aiProposal.code }));
    setActiveFile(proposalFile);
    setAiProposal(null);
    setNotice("طُبّق الاقتراح داخل المحرر. راجعه ثم اضغط حفظ قبل البناء.");
    setError("");
  }

  function loadExample(code: string) {
    if (projectFiles[activeFile]?.trim() && !window.confirm("سيستبدل المثال محتوى الملف المفتوح. هل تريد المتابعة؟")) return;
    setProjectFiles((current) => ({ ...current, [activeFile]: code }));
    setAiProposal(null);
    setNotice("تم تحميل المثال في المحرر؛ احفظه قبل البناء.");
  }

  const coreInstalled = coreStatus?.fqbn === fqbn &&
    coreStatus.location === (installationLocation?.path ?? "")
    ? coreStatus.installed
    : null;
  const canBuild = available === true && !busy && hardwareAllowed;
  const canBuildFirmware = canBuild && coreInstalled === true;
  const installationLocationReady = Boolean(installationLocation?.selected &&
    installationLocation.path === installationLocationInput.trim());

  return (
    <main className="microcontroller-studio" dir="rtl">
      <header className="microcontroller-header">
        <div className="microcontroller-title">
          <span className="microcontroller-mark"><Cpu size={23} /></span>
          <div>
            <p className="microcontroller-eyebrow">AI TASKFLOW · EMBEDDED</p>
            <h1>محرر المتحكمات الدقيقة</h1>
            <p>بيئة Arduino داخل TaskFlow: ملفات ومحرر C++، مساعد AI، منصات ومكتبات، بناء ورفع ومراقبة Serial.</p>
          </div>
        </div>
        <div className="microcontroller-header-actions">
          <span className="microcontroller-ai-label"><Sparkles size={16} /> محرر مستقل بمساعد AI</span>
          {onOpenAgent && <button type="button" onClick={onOpenAgent}>فتح TF CODE Agent</button>}
        </div>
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
      {available === null && <p className="microcontroller-muted" role="status">جارٍ تجهيز المشروع وتنزيل Arduino CLI الرسمي تلقائيًا إذا لم يكن مثبتًا...</p>}
      {error && <p className="microcontroller-error" role="alert">{error}</p>}
      {notice && <p className="microcontroller-notice" role="status">{notice}</p>}
      {discoveryError && <p className="microcontroller-error" role="alert">تعذّر اكتشاف المتحكمات تلقائيًا: {discoveryError}</p>}

      <div className="microcontroller-grid">
        <section className="microcontroller-editor">
          <div className="microcontroller-section-heading">
            <div><CircuitBoard size={18} /><h2>Firmware</h2></div>
            <div className="microcontroller-editor-actions">
              <button type="button" onClick={() => void openInTfCode()} disabled={!projectId || Boolean(busy)}>
                {busy === "launch" ? <LoaderCircle className="microcontroller-spin" size={15} /> : <ExternalLink size={15} />} فتح TF CODE
              </button>
              <button type="button" onClick={() => void saveProject()} disabled={!projectId || Boolean(busy)}>
                {busy === "save" ? <LoaderCircle className="microcontroller-spin" size={15} /> : <Check size={15} />} حفظ
              </button>
              <button className="primary" type="button" onClick={() => void runAction("compile")} disabled={!canBuildFirmware || !fqbn}>
                {busy === "compile" ? <LoaderCircle className="microcontroller-spin" size={15} /> : <Zap size={15} />} تحقق وبناء
              </button>
              <button
                className="primary microcontroller-flash-button"
                type="button"
                onClick={() => void saveAndUpload()}
                disabled={!canBuildFirmware || !fqbn || !port || Boolean(busy)}
              >
                {busy === "upload" || busy === "save"
                  ? <LoaderCircle className="microcontroller-spin" size={15} />
                  : <Upload size={15} />}
                حفظ ورفع إلى البورد
              </button>
            </div>
          </div>
          <div className="microcontroller-project-toolbar">
            <label className="microcontroller-project-picker">المشروع
              <select value={projectId} onChange={(event) => void selectProject(event.target.value)} disabled={Boolean(busy)}>
                {projects.map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}
              </select>
            </label>
            <input
              className="microcontroller-new-project-name"
              value={newProjectName}
              onChange={(event) => setNewProjectName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void createProject();
                }
              }}
              maxLength={80}
              placeholder="اسم مشروع جديد..."
              aria-label="اسم مشروع Firmware جديد"
            />
            <button type="button" onClick={() => void createProject()} disabled={!projectId || Boolean(busy)}>
              <FilePlus2 size={14} /> مشروع جديد
            </button>
            <label className="microcontroller-file-add">
              <span>ملف جديد</span>
              <input value={newFileName} onChange={(event) => setNewFileName(event.target.value)} onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addProjectFile();
                }
              }} placeholder="Sensor.h" aria-label="اسم ملف جديد" />
              <button type="button" onClick={addProjectFile}><FilePlus2 size={14} /> إضافة</button>
            </label>
            <input ref={filePickerRef} className="microcontroller-file-input" type="file" accept=".ino,.h,.hpp,.c,.cc,.cpp,text/plain" multiple onChange={(event) => void importProjectFiles(event)} />
            <button type="button" onClick={() => filePickerRef.current?.click()}><FileDown size={14} /> استيراد ملفات</button>
            <button type="button" onClick={downloadActiveFile}><FileCode2 size={14} /> تنزيل الملف</button>
            <select aria-label="أمثلة جاهزة" value="" onChange={(event) => {
              const example = EXAMPLES.find((item) => item.name === event.target.value);
              if (example) loadExample(example.code);
            }}>
              <option value="">أمثلة جاهزة...</option>
              {EXAMPLES.map((example) => <option value={example.name} key={example.name}>{example.name}</option>)}
            </select>
          </div>
          <div className="microcontroller-file-tabs" role="tablist" aria-label="ملفات المشروع">
            {Object.keys(projectFiles).filter(isFirmwareFile).sort().map((path) => (
              <button
                type="button"
                role="tab"
                aria-selected={path === activeFile}
                className={path === activeFile ? "active" : ""}
                key={path}
                onClick={() => {
                  setActiveFile(path);
                  setAiProposal(null);
                }}
              >
                <FileCode2 size={13} /> {path.split("/").pop()}
              </button>
            ))}
          </div>
          <div className="microcontroller-sketch-path">{activeFile} · مساحة المتحكمات المستقلة</div>
          <CodeMirror
            className="microcontroller-code"
            value={projectFiles[activeFile] ?? ""}
            height="520px"
            theme="dark"
            extensions={[cpp()]}
            aria-label={`محتوى ${activeFile}`}
            onChange={(content) => {
              setProjectFiles((current) => ({ ...current, [activeFile]: content }));
            }}
          />
          <div className="microcontroller-editor-status" dir="ltr">
            <span>C++ / Arduino</span>
            <span>{(projectFiles[activeFile] ?? "").split("\n").length} lines</span>
            <span>{(projectFiles[activeFile] ?? "").length} chars</span>
          </div>
          <section className="microcontroller-ai-panel">
            <div className="microcontroller-section-heading"><div><Bot size={17} /><h2>مساعد Firmware</h2></div><span>الاقتراح لا يُطبّق تلقائيًا</span></div>
            <label>مزوّد AI<select value={providerId} onChange={(event) => setProviderId(event.target.value)} disabled={!providers.length}>
              {providers.length
                ? providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)
                : <option value="">أضف مزوّدًا من الإعدادات</option>}
            </select></label>
            <label>ما الذي تريد تعديله؟<textarea className="microcontroller-ai-prompt" value={aiPrompt} onChange={(event) => setAiPrompt(event.target.value)} placeholder="مثال: أضف قراءة حساس DHT22 واطبع الحرارة والرطوبة عبر Serial." /></label>
            <button className="primary" type="button" onClick={() => void askAiToEdit()} disabled={!projectId || !providerId || aiBusy || Boolean(busy)}>
              {aiBusy ? <LoaderCircle className="microcontroller-spin" size={14} /> : <Sparkles size={14} />} اطلب اقتراحًا للملف المفتوح
            </button>
            {aiProposal && (
              <div className="microcontroller-ai-proposal">
                <strong>مراجعة اقتراح {proposalFile}</strong>
                {aiProposal.explanation && <div className="microcontroller-ai-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{aiProposal.explanation}</ReactMarkdown></div>}
                <pre dir="ltr">{aiProposal.code}</pre>
                <div className="microcontroller-inline-actions">
                  <button className="primary" type="button" onClick={applyAiProposal}><Check size={14} /> تطبيق في المحرر</button>
                  <button type="button" onClick={() => setAiProposal(null)}>رفض الاقتراح</button>
                </div>
              </div>
            )}
          </section>
          <p className="microcontroller-hint">وضع المراجعة: لا تُنفّذ الأوامر ولا تُرفع البرامج ولا تُطبّق تعديلات AI دون إجراء صريح منك.</p>
        </section>

        <aside className="microcontroller-sidebar">
          <section className="microcontroller-card">
            <div className="microcontroller-section-heading"><div><Cable size={17} /><h2>البورد والمنفذ</h2></div></div>
            <label>نوع المتحكم
              <select value={fqbn} onChange={(event) => {
                setFqbn(event.target.value);
                const match = boards.find((board) => board.fqbn === event.target.value);
                if (match) setPort(match.port);
              }} disabled={Boolean(busy)}>
                <option value="">اختر نوع البورد...</option>
                {BOARD_OPTIONS.map((board) => <option value={board.fqbn} key={board.fqbn}>{board.label}</option>)}
                {[...new Map(boards.filter((board) => board.fqbn && !BOARD_OPTIONS.some((choice) => choice.fqbn === board.fqbn))
                  .map((board) => [board.fqbn, board])).values()].map((board) =>
                  <option value={board.fqbn} key={board.fqbn}>{board.name} · اكتُشف تلقائيًا</option>)}
              </select>
            </label>
            <div className={`microcontroller-platform-status ${coreInstalled === false ? "missing" : ""}`} role="status">
              <strong>{!fqbn
                ? "اختر البورد للتحقق من منصتها"
                : coreInstalled === null
                  ? "جارٍ التحقق من منصة البورد..."
                  : coreInstalled
                    ? "منصة البورد مثبتة"
                    : `منصة ${fqbn.split(":").slice(0, 2).join(":")} غير مثبتة`}</strong>
              <p>
                مجلد المنصات والمكتبات:
                {" "}
                {installationLocation?.selected
                  ? <code dir="ltr">{installationLocation.path}</code>
                  : "لم تختر مجلدًا بعد"}
              </p>
              <label>
                مسار المجلد الكامل
                <input
                  type="text"
                  value={installationLocationInput}
                  onChange={(event) => setInstallationLocationInput(event.target.value)}
                  disabled={!canBuild}
                  placeholder="مثال: D:\Arduino"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <button
                type="button"
                disabled={!canBuild || !installationLocationInput.trim() || Boolean(busy)}
                onClick={() => void runAction("set-install-location", {
                  location_path: installationLocationInput,
                })}
              >
                {busy === "set-install-location"
                  ? <LoaderCircle className="microcontroller-spin" size={14} />
                  : <Check size={14} />}
                اعتماد مجلد التثبيت
              </button>
              <small>انسخ مسار مجلد موجود من شريط عنوان مستكشف الملفات. مثال: <code dir="ltr">D:\Arduino</code>. لن يبدأ أي تنزيل حتى توافق عليه.</small>
              {fqbn && coreInstalled === false && (
                <div>
                  <p>هل تسمح بتثبيت منصة هذا البورد؟ لن يبدأ التثبيت إلا بعد اختيار المجلد والضغط على الزر.</p>
                  <button
                    className="primary"
                    type="button"
                    disabled={!canBuild || !installationLocationReady || Boolean(busy)}
                    onClick={() => void runAction("install-core", {
                      identifier: fqbn.split(":").slice(0, 2).join(":"),
                      additional_urls: platformUrls(fqbn),
                    })}
                  >
                    {busy === "install-core"
                      ? <LoaderCircle className="microcontroller-spin" size={14} />
                      : <HardDriveDownload size={14} />}
                    موافقة وتثبيت منصة البورد
                  </button>
                </div>
              )}
            </div>
            <p className="microcontroller-device-status" role="status">
              <span className={boards.length ? "connected" : ""} />
              {boards.length
                ? `تم اكتشاف ${new Set(boards.map((board) => board.port)).size} منفذ/متحكم — تحديث تلقائي كل 3 ثوانٍ`
                : "جارٍ البحث تلقائيًا عن متحكمات USB/Serial متصلة"}
            </p>
            <label>المنفذ المكتشف
              <select value={port} onChange={(event) => setPort(event.target.value)}>
                <option value="">اختر منفذًا متصلًا...</option>
                {[...new Map(boards.filter((board) => SERIAL_PORT_PATTERN.test(board.port))
                  .map((board) => [board.port, board])).values()].map((board) =>
                  <option value={board.port} key={board.port}>{board.name} · {board.port}</option>)}
              </select>
            </label>
            <div className="microcontroller-inline-actions">
              <button type="button" disabled={!canBuild} onClick={() => void runAction("boards")}><RefreshCw size={14} /> اكتشاف المنافذ</button>
            </div>
            {(fqbn === "esp32:esp32:esp32" || fqbn === "esp32:esp32:esp32c3") && (
              <button
                type="button"
                className="microcontroller-recovery-button"
                disabled={!canBuild || !installationLocationReady || !port || serialConnected || Boolean(busy)}
                onClick={() => {
                  const confirmed = window.confirm(
                    "سيتم مسح ذاكرة الفلاش بالكامل للوحة ESP32 على المنفذ المحدد، بما في ذلك البرنامج والإعدادات وبيانات الشبكة المحفوظة. لا يمكن التراجع عن ذلك. هل تريد المتابعة؟",
                  );
                  if (confirmed) void runAction("erase-flash", { fqbn, port });
                }}
              >
                {busy === "erase-flash"
                  ? <LoaderCircle className="microcontroller-spin" size={14} />
                  : <HardDriveDownload size={14} />}
                مسح البرنامج والإعدادات من ESP32
              </button>
            )}
            <small className="microcontroller-hint">يتحقق TaskFlow من المنصة عند اختيار البورد. لن يثبتها أو يبدأ البناء والرفع دون اختيار مجلد وموافقتك الصريحة.</small>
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
            <div className="microcontroller-section-heading"><div><Library size={17} /><h2>مكتبات Arduino</h2></div></div>
            {!installationLocationReady && (
              <p className="microcontroller-hint">المكتبات معطلة حتى تعتمد مسار مجلد Arduino الموجود من قسم البورد والمنفذ.</p>
            )}
            <form className="microcontroller-search" onSubmit={(event) => { event.preventDefault(); void runAction("search-libraries", { query }); }}>
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="مثال: شاشة OLED أو DHT22..." aria-label="البحث عن مكتبة" />
              <button type="submit" disabled={!canBuild || query.trim().length < 2}><Search size={15} /> بحث</button>
            </form>
            <div className="microcontroller-library-picks">
              <strong>مكتبات مقترحة</strong>
              <div>{RECOMMENDED_LIBRARIES.map((library) => (
                <button
                  type="button"
                  key={library.name}
                  title={library.purpose}
                  disabled={!canBuild || !installationLocationReady || Boolean(busy)}
                  onClick={() => void runAction("install-library", { identifier: library.name })}
                >
                  <Library size={13} /> {library.name}
                </button>
              ))}</div>
            </div>
            {librarySearchDone && (
              <div className="microcontroller-library-results" aria-live="polite">
                <strong>نتائج مكتبة Arduino الرسمية</strong>
                {libraryResults.length
                  ? libraryResults.map((library) => (
                    <article key={`${library.name}:${library.version}`}>
                      <div><b>{library.name}</b>{library.version && <small>الإصدار {library.version}</small>}</div>
                      {library.sentence && <p>{library.sentence}</p>}
                      {library.author && <small>{library.author}</small>}
                      {library.architectures && <small>المعماريات: {library.architectures}</small>}
                      <button
                        className="primary"
                        type="button"
                        disabled={!canBuild || !installationLocationReady || Boolean(busy) || !libraryWorksWithBoard(library, fqbn)}
                        onClick={() => void runAction("install-library", { identifier: library.name })}
                      >
                        {!libraryWorksWithBoard(library, fqbn)
                          ? "غير متوافقة مع البورد"
                          : busy === "install-library"
                            ? <LoaderCircle className="microcontroller-spin" size={14} />
                            : <Library size={14} />}
                        {libraryWorksWithBoard(library, fqbn) ? "تثبيت" : ""}
                      </button>
                    </article>
                  ))
                  : <p>لم تظهر نتائج منظمة. راجع مخرجات Arduino CLI أو جرّب عبارة بحث أقصر.</p>}
              </div>
            )}
            <small className="microcontroller-hint">البحث متصل بفهرس Arduino الرسمي الذي يضم آلاف المكتبات. تثبيت المكتبة يتم عند ضغط اسمها أو زر تثبيت.</small>
          </section>
        </aside>
      </div>

      <section className="microcontroller-output" aria-live="polite">
        <div className="microcontroller-section-heading">
          <div><Zap size={17} /><h2>مخرجات Arduino CLI</h2></div>
          {busy && (busy === "compile" || busy === "upload")
            ? <span><LoaderCircle className="microcontroller-spin" size={14} /> {busy === "upload" ? "رفع" : "بناء"} · {formatElapsed(buildElapsedSeconds)}</span>
            : busy && <span><LoaderCircle className="microcontroller-spin" size={14} /> الأمر قيد التنفيذ...</span>}
        </div>
        <div className="microcontroller-terminal-controls">
          <label><Terminal size={14} /> أمر Arduino CLI يدوي
            <input
              dir="ltr"
              value={terminalCommand}
              onChange={(event) => setTerminalCommand(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void runTerminalCommand(); }}
              placeholder="arduino-cli core list"
              disabled={Boolean(busy)}
            />
          </label>
          <button type="button" onClick={() => void runTerminalCommand()} disabled={Boolean(busy) || !terminalCommand.trim()}><Terminal size={14} /> تشغيل</button>
        </div>
        <div className="microcontroller-terminal-presets" aria-label="أوامر Arduino جاهزة">
          {[
            ["الإصدار", "arduino-cli version"],
            ["قائمة المنصات", "arduino-cli core list"],
            ["قائمة اللوحات", "arduino-cli board list"],
            ["قائمة المكتبات", "arduino-cli lib list"],
          ].map(([label, command]) => (
            <button type="button" key={command} disabled={Boolean(busy)} onClick={() => void runTerminalCommand(command)}>{label}</button>
          ))}
        </div>
        {terminalHistory.length > 0 && (
          <div className="microcontroller-terminal-history"><strong>الأوامر السابقة</strong>{terminalHistory.map((command) => (
            <button type="button" dir="ltr" key={command} disabled={Boolean(busy)} onClick={() => setTerminalCommand(command)}>{command}</button>
          ))}</div>
        )}
        <pre dir="ltr" className="microcontroller-terminal-output">{output || "سيظهر هنا ناتج البناء واكتشاف البوردات وإدارة المكتبات سطرًا بسطر."}</pre>
      </section>
    </main>
  );
}
