import { useCallback, useEffect, useState } from "react";
import {
  Bot,
  Check,
  Code2,
  ExternalLink,
  GitBranch,
  LoaderCircle,
  MessageSquareText,
  Palette,
  Plus,
  PlugZap,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import { API_BASE, apiFetch } from "./api";
import { useLanguage } from "./localization";
import "./MCPConnections.css";

type McpTool = {
  name: string;
  title: string;
  description: string;
  input_schema: Record<string, unknown>;
};

type McpConnection = {
  id: string;
  name: string;
  transport: "http" | "stdio";
  endpoint: string;
  command: string;
  argument_count: number;
  enabled: boolean;
  has_auth: boolean;
  canva_client_configured: boolean;
  tool_count: number;
  tools: McpTool[];
};

type RegistryServer = {
  name: string;
  title: string;
  description: string;
  endpoint: string;
  website_url: string;
};

type DraftTransport = "http" | "stdio";
type McpTab = "discover" | "connections" | "add";

const CANVA_MCP_ENDPOINT = "https://api.canva.com/connect/v1/mcp";
const LEGACY_CANVA_MCP_ENDPOINT = "https://mcp.canva.com/mcp";

function isCanvaEndpoint(endpoint: string) {
  const normalized = endpoint.replace(/\/+$/, "");
  return normalized === CANVA_MCP_ENDPOINT || normalized === LEGACY_CANVA_MCP_ENDPOINT;
}

const featuredServers: Array<RegistryServer & { brand: "canva" | "higgsfield"; category: string }> = [
  {
    name: "com.canva.mcp/mcp",
    title: "Canva",
    description: "Create, search, edit, and export designs and assets from Canva.",
    endpoint: CANVA_MCP_ENDPOINT,
    website_url: "https://www.canva.com",
    brand: "canva",
    category: "Design",
  },
  {
    name: "app.higgsfield.agentwares/marketplace",
    title: "Agentwares by Higgsfield",
    description: "A Higgsfield-hosted marketplace for AI-agent workflows, prompt packs, and MCP configurations.",
    endpoint: "https://agentwares.higgsfield.app/mcp",
    website_url: "https://agentwares.higgsfield.app",
    brand: "higgsfield",
    category: "AI workflows",
  },
];

function canvaCallbackUri() {
  const callback = new URL(API_BASE);
  callback.hostname = "127.0.0.1";
  callback.pathname = "/api/mcp/oauth/callback";
  callback.search = "";
  callback.hash = "";
  return callback.toString();
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await apiFetch(`${API_BASE}${path}`, { ...init, headers });
  if (!response.ok) {
    if (response.status === 404 && path.startsWith("/api/mcp/")) {
      throw new Error(path.endsWith("/oauth-status") ? "MCP_OAUTH_API_NOT_FOUND" : "MCP_API_NOT_FOUND");
    }
    let detail = `Request failed (${response.status})`;
    try {
      const body: unknown = await response.json();
      if (typeof body === "object" && body !== null && "detail" in body && typeof body.detail === "string") {
        detail = body.detail;
      }
    } catch {
      // The response body may not be JSON.
    }
    throw new Error(detail);
  }
  return response.json() as Promise<T>;
}

function formatMcpError(reason: unknown, english: boolean) {
  if (reason instanceof Error && reason.message === "MCP_OAUTH_API_NOT_FOUND") {
    return english
      ? "The local backend is older than this Canva connector. Restart TaskFlow from this project's start-all.bat, then retry."
      : "نسخة الخادم المحلي أقدم من موصل Canva الحالي. أعد تشغيل TaskFlow من ملف start-all.bat داخل مجلد هذا المشروع ثم أعد المحاولة.";
  }
  if (reason instanceof Error && reason.message === "MCP_API_NOT_FOUND") {
    return english
      ? "This local backend does not have the required MCP API. Restart TaskFlow from this project's start-all.bat, then retry."
      : "الخادم المحلي لا يحتوي مسارات MCP المطلوبة. أعد تشغيل TaskFlow من ملف start-all.bat داخل مجلد هذا المشروع ثم أعد المحاولة.";
  }
  if (reason instanceof TypeError && /fetch/i.test(reason.message)) {
    return english
      ? "Could not reach the local TaskFlow API. Check that start-all.bat is still running, then retry."
      : "تعذّر الوصول إلى خادم TaskFlow المحلي. تأكد أن start-all.bat ما زال يعمل ثم أعد المحاولة.";
  }
  return reason instanceof Error
    ? reason.message
    : english ? "The MCP request failed." : "تعذّر تنفيذ طلب MCP.";
}

function registryBrand(server: RegistryServer) {
  const identity = `${server.name} ${server.title} ${server.website_url}`.toLowerCase();
  if (identity.includes("canva")) return "canva";
  if (identity.includes("higgsfield")) return "higgsfield";
  if (identity.includes("github")) return "github";
  return "generic";
}

function RegistryMark({ server }: { server: RegistryServer }) {
  const brand = registryBrand(server);
  return (
    <span className={`mcp-registry-icon ${brand}`} aria-hidden="true">
      {brand === "canva" ? <Palette size={18} />
        : brand === "higgsfield" ? <Sparkles size={18} />
          : brand === "github" ? <GitBranch size={18} />
            : <Code2 size={18} />}
    </span>
  );
}

export default function MCPConnections({ onOpenChat }: { onOpenChat: () => void }) {
  const language = useLanguage();
  const english = language === "en";
  const [activeTab, setActiveTab] = useState<McpTab>("discover");
  const [connections, setConnections] = useState<McpConnection[]>([]);
  const [registry, setRegistry] = useState<RegistryServer[]>([]);
  const [transport, setTransport] = useState<DraftTransport>("http");
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [headersText, setHeadersText] = useState("{}");
  const [envText, setEnvText] = useState("{}");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [testedTools, setTestedTools] = useState<Record<string, McpTool[]>>({});
  const [canvaCredentials, setCanvaCredentials] = useState<
    Record<string, { clientId: string; clientSecret: string }>
  >({});

  const loadConnections = useCallback(async () => {
    const result = await requestJson<McpConnection[]>("/api/mcp/connections");
    setConnections(result);
    setError("");
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const result = await requestJson<McpConnection[]>("/api/mcp/connections");
          if (active) {
            setConnections(result);
            setError("");
          }
          return;
        } catch (reason) {
          if (!active) return;
          const canRetry = reason instanceof TypeError && /fetch/i.test(reason.message) && attempt < 2;
          if (!canRetry) {
            setError(formatMcpError(reason, english));
            return;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 750 * (attempt + 1)));
        }
      }
    })();
    return () => { active = false; };
  }, [english]);

  async function searchRegistry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("registry");
    setError("");
    try {
      const result = await requestJson<{ servers: RegistryServer[] }>(
        `/api/mcp/registry?search=${encodeURIComponent(search.trim())}`,
      );
      setRegistry(result.servers);
    } catch (reason) {
      setError(formatMcpError(reason, english));
    } finally {
      setBusy("");
    }
  }

  async function saveConnection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const args = argsText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
      const payload = transport === "http"
        ? {
          name,
          transport,
          endpoint,
          headers: JSON.parse(headersText) as Record<string, string>,
        }
        : {
          name,
          transport,
          command,
          args,
          env: JSON.parse(envText) as Record<string, string>,
        };
      await requestJson<McpConnection>("/api/mcp/connections", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setName("");
      setEndpoint("");
      setCommand("");
      setArgsText("");
      setHeadersText("{}");
      setEnvText("{}");
      await loadConnections();
      setNotice(english ? "Saved. The server has not been started." : "تم الحفظ؛ لم يتم تشغيل الخادم.");
    } catch (reason) {
      setError(formatMcpError(reason, english));
    } finally {
      setBusy("");
    }
  }

  async function testConnection(connection: McpConnection) {
    const isCanva = isCanvaEndpoint(connection.endpoint);
    if (isCanva && !connection.canva_client_configured) {
      const setup = document.getElementById(`mcp-canva-setup-${connection.id}`);
      setup?.setAttribute("open", "");
      setup?.scrollIntoView({ behavior: "smooth", block: "center" });
      setError(english
        ? "Set up your Canva Developer Portal app first. Register the callback URL shown below and save its Client ID and Secret."
        : "أعدّ تطبيقك في بوابة Canva أولًا. سجّل رابط الرجوع الظاهر أدناه ثم احفظ معرّف العميل والسر.");
      return;
    }
    const prompt = isCanva
      ? (english
        ? "Connect to Canva and load its available tools? TaskFlow will open Canva in your browser so you can approve access. Your Canva password is never entered or stored in TaskFlow."
        : "هل تريد ربط Canva وتحميل الأدوات المتاحة؟ سيفتح TaskFlow صفحة Canva في المتصفح لتوافق على الوصول. لن نطلب كلمة مرور Canva أو نخزنها.")
      : connection.transport === "stdio"
      ? (english
        ? `Start the local process "${connection.command}" with ${connection.argument_count} configured argument(s) and read its MCP tool list? Only proceed if you trust this command and its source.`
        : `هل تسمح بتشغيل "${connection.command}" محليًا مع ${connection.argument_count} من المعاملات المحفوظة لقراءة أدوات MCP؟ وافق فقط إذا كنت تثق بالأمر ومصدره.`)
      : (english
        ? `Connect to ${connection.endpoint} and read its MCP tool list? This sends a request to an external service.`
        : `هل تسمح بالاتصال بـ ${connection.endpoint} لقراءة أدوات MCP؟ سيُرسل طلب إلى خدمة خارجية.`);
    if (!window.confirm(prompt)) return;
    const canvaWindow = isCanva
      ? window.open("about:blank", "taskflow-canva-oauth", "popup,width=640,height=760")
      : null;
    if (isCanva && !canvaWindow) {
      setError(english
        ? "Allow pop-ups for TaskFlow, then retry connecting Canva."
        : "اسمح بالنوافذ المنبثقة لـ TaskFlow ثم أعد محاولة ربط Canva.");
      return;
    }
    if (canvaWindow) canvaWindow.opener = null;
    setBusy(connection.id);
    setError("");
    setNotice(isCanva
      ? (english ? "Starting a secure Canva connection…" : "جارٍ بدء اتصال آمن مع Canva…")
      : "");
    let canvaAuthorizationOpened = false;
    try {
      const testRequest = requestJson<{ tools: McpTool[] }>(`/api/mcp/connections/${connection.id}/test`, {
        method: "POST",
        body: JSON.stringify({ confirmed: true }),
      });
      if (isCanva) {
        const testSettled = testRequest.then(() => true, () => true);
        const deadline = Date.now() + 60_000;
        while (!canvaAuthorizationOpened && Date.now() < deadline) {
          const settled = await Promise.race([
            testSettled,
            new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 350)),
          ]);
          if (settled) break;

          const oauthStatus = await requestJson<{ waiting: boolean; authorization_url: string | null }>(
            `/api/mcp/connections/${connection.id}/oauth-status`,
          );
          if (oauthStatus.authorization_url) {
            const authorizationUrl = new URL(oauthStatus.authorization_url);
            if (
              authorizationUrl.protocol !== "https:" ||
              !(authorizationUrl.hostname === "canva.com" || authorizationUrl.hostname.endsWith(".canva.com"))
            ) {
              throw new Error("Canva returned an invalid authorization URL.");
            }
            canvaWindow?.location.replace(authorizationUrl.toString());
            canvaAuthorizationOpened = true;
            setNotice(english
              ? "Approve TaskFlow in the Canva window to finish connecting."
              : "وافق على ربط TaskFlow في نافذة Canva لإكمال الاتصال.");
          }
        }
        if (!canvaAuthorizationOpened && !(await testSettled)) {
          throw new Error(english
            ? "Canva did not start its authorization flow. Check the local backend and retry."
            : "لم يبدأ Canva تدفق التفويض. تحقق من الخادم المحلي ثم أعد المحاولة.");
        }
      }

      const result = await testRequest;
      if (isCanva && !canvaAuthorizationOpened) canvaWindow?.close();
      setTestedTools((current) => ({ ...current, [connection.id]: result.tools }));
      await loadConnections();
      setNotice(english
        ? `Connected to ${connection.name}. ${result.tools.length} tools are available to AI after approval.`
        : `تم الاتصال بـ ${connection.name}. أصبحت ${result.tools.length} أداة متاحة للذكاء الاصطناعي بعد موافقتك.`);
    } catch (reason) {
      if (canvaWindow && !canvaAuthorizationOpened) {
        canvaWindow.document.title = english ? "Canva connection needs attention" : "تعذّر بدء اتصال Canva";
        const heading = canvaWindow.document.createElement("h2");
        heading.textContent = english ? "TaskFlow could not start Canva" : "تعذّر على TaskFlow بدء ربط Canva";
        const message = canvaWindow.document.createElement("p");
        message.textContent = formatMcpError(reason, english);
        const closeButton = canvaWindow.document.createElement("button");
        closeButton.type = "button";
        closeButton.textContent = english ? "Close this window" : "إغلاق النافذة";
        closeButton.addEventListener("click", () => canvaWindow.close());
        canvaWindow.document.body.replaceChildren(heading, message, closeButton);
        canvaWindow.document.body.style.cssText =
          "font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:24px;color:#eee;background:#111;border-radius:16px";
        heading.style.color = "#ffb8ad";
        closeButton.style.cssText =
          "padding:9px 14px;margin-top:12px;border:1px solid #555;border-radius:8px;color:#eee;background:#222;cursor:pointer";
      }
      setError(formatMcpError(reason, english));
    } finally {
      setBusy("");
    }
  }

  async function saveCanvaCredentials(event: React.FormEvent<HTMLFormElement>, connection: McpConnection) {
    event.preventDefault();
    const credentials = canvaCredentials[connection.id];
    if (!credentials?.clientId.trim() || !credentials.clientSecret) {
      setError(english
        ? "Enter the Client ID and Client Secret from your Canva Developer Portal app."
        : "أدخل معرّف العميل والسر من تطبيق Canva في بوابة المطورين.");
      return;
    }
    setBusy(`${connection.id}:credentials`);
    setError("");
    setNotice("");
    try {
      await requestJson<{ configured: boolean; redirect_uri: string }>(
        `/api/mcp/connections/${connection.id}/canva-credentials`,
        {
          method: "PUT",
          body: JSON.stringify({
            client_id: credentials.clientId,
            client_secret: credentials.clientSecret,
          }),
        },
      );
      setCanvaCredentials((current) => ({ ...current, [connection.id]: { clientId: "", clientSecret: "" } }));
      await loadConnections();
      setNotice(english
        ? "Canva app credentials were saved encrypted. Confirm the exact callback URL is registered in Canva, then connect."
        : "حُفظت بيانات تطبيق Canva مشفّرة. تأكد من تسجيل رابط الرجوع نفسه في Canva ثم ابدأ الاتصال.");
    } catch (reason) {
      setError(formatMcpError(reason, english));
    } finally {
      setBusy("");
    }
  }

  async function toggleConnection(connection: McpConnection) {
    setBusy(connection.id);
    setError("");
    try {
      await requestJson<McpConnection>(`/api/mcp/connections/${connection.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !connection.enabled }),
      });
      await loadConnections();
    } catch (reason) {
      setError(formatMcpError(reason, english));
    } finally {
      setBusy("");
    }
  }

  async function deleteConnection(connection: McpConnection) {
    const confirmed = window.confirm(english
      ? `Remove ${connection.name} and its encrypted connection settings?`
      : `هل تريد إزالة ${connection.name} وإعدادات الاتصال المشفّرة؟`);
    if (!confirmed) return;
    setBusy(connection.id);
    setError("");
    try {
      const response = await apiFetch(`${API_BASE}/api/mcp/connections/${connection.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      setConnections((current) => current.filter((item) => item.id !== connection.id));
      setTestedTools((current) => {
        const next = { ...current };
        delete next[connection.id];
        return next;
      });
    } catch (reason) {
      setError(formatMcpError(reason, english));
    } finally {
      setBusy("");
    }
  }

  function chooseRegistryServer(server: RegistryServer) {
    setTransport("http");
    setName(server.title);
    setEndpoint(server.endpoint);
    setHeadersText("{}");
    setNotice(english
      ? "Review the publisher and endpoint, then save. Registry entries are community-published and are not security-reviewed by TaskFlow."
      : "راجع الناشر والرابط ثم احفظ. إدخالات السجل ينشرها المجتمع ولم يفحصها TaskFlow أمنيًا.");
    setActiveTab("add");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const copy = english
    ? {
      title: "MCP connections",
      intro: "Connect trusted MCP servers so AI can request their tools during chat.",
      warning: "Every server test and every tool call requires your confirmation. External tools may read, change, or send data. MCP descriptions and results are untrusted input.",
      registryTitle: "Public server directory",
      registryNote: "The official registry is a community catalog, not an endorsement or security review.",
      search: "Search servers",
      searchPlaceholder: "GitHub, files, browser…",
      formTitle: "Add a server",
      transport: "Connection type",
      http: "Remote HTTP",
      stdio: "Local process (stdio)",
      displayName: "Display name",
      endpoint: "Streamable HTTP endpoint",
      headers: "HTTP headers (JSON, secrets encrypted on the backend)",
      command: "Executable",
      args: "Arguments (one per line; no shell is used)",
      env: "Environment variables (JSON, encrypted on the backend)",
      save: "Save without starting",
      saved: "Saved servers",
      empty: "No MCP servers added yet.",
      tools: "tools",
      tested: "Test and load tools",
      connectCanva: "Connect Canva account",
      reconnectCanva: "Reconnect Canva",
      canvaSetupFirst: "Set up Canva app first",
      canvaAppSetup: "Set up Canva app",
      canvaAppConfigured: "Canva app configured",
      canvaAppIntro: "Canva requires an app created in its Developer Portal. Enable Canva MCP, then copy its credentials here. TaskFlow encrypts them on the local backend and never returns the secret.",
      canvaClientId: "Canva Client ID",
      canvaClientSecret: "Canva Client Secret",
      canvaRedirectUri: "Register this exact redirect URL in Canva",
      canvaSaveCredentials: "Save app credentials",
      canvaDeveloperPortal: "Open Canva Developer Portal",
      canvaDocs: "Canva MCP setup guide",
      enabled: "Available to AI",
      disabled: "Disabled",
      encrypted: "encrypted credentials",
      refresh: "Refresh connections",
      remove: "Remove",
      chat: "Open AI chat",
      localWarning: "A local command starts only after confirmation. TaskFlow launches the executable directly; it does not run shell commands.",
      noTools: "No tools have been loaded. Test this connection after reviewing its source.",
      website: "Publisher site",
      discover: "Discover",
      connectionsTab: "My connections",
      addTab: "Add a server",
      featuredTitle: "Popular MCP integrations",
      featuredIntro: "Choose an integration to review its endpoint. Nothing connects until you save and test it.",
      featuredBadge: "Featured",
      setup: "Review connection",
      officialEndpoint: "Official endpoint",
      providerTitle: "One connection, your chosen AI",
      providerIntro: "TaskFlow supplies approved MCP tools to the selected chat model. Availability depends on your configured provider.",
      openAi: "OpenAI / ChatGPT API",
      claude: "Claude through a compatible gateway",
      copilot: "GitHub Copilot",
      retry: "Retry",
      featuredCatalogNote: "Canva's endpoint is listed in the MCP Registry. Agentwares is a Higgsfield-hosted marketplace, not Higgsfield's video-generation API.",
    }
    : {
      title: "اتصالات MCP",
      intro: "اربط خوادم MCP موثوقة ليتمكن الذكاء الاصطناعي من طلب أدواتها أثناء المحادثة.",
      warning: "كل اختبار خادم وكل استدعاء أداة يتطلب موافقتك. قد تقرأ الأدوات الخارجية البيانات أو تغيّرها أو ترسلها. أوصاف الخادم والنتائج محتوى غير موثوق.",
      registryTitle: "دليل الخوادم العام",
      registryNote: "السجل الرسمي فهرس مجتمعي وليس تزكية أو مراجعة أمنية.",
      search: "ابحث عن خوادم",
      searchPlaceholder: "GitHub، ملفات، متصفح…",
      formTitle: "إضافة خادم",
      transport: "نوع الاتصال",
      http: "HTTP بعيد",
      stdio: "عملية محلية (stdio)",
      displayName: "الاسم المعروض",
      endpoint: "رابط Streamable HTTP",
      headers: "ترويسات HTTP (JSON، تُشفّر الأسرار في الخادم)",
      command: "البرنامج التنفيذي",
      args: "المعاملات (كل معامل في سطر؛ لا يُستخدم Shell)",
      env: "متغيرات البيئة (JSON، تُشفّر في الخادم)",
      save: "حفظ دون تشغيل",
      saved: "الخوادم المحفوظة",
      empty: "لم تتم إضافة خوادم MCP بعد.",
      tools: "أدوات",
      tested: "اختبار وتحميل الأدوات",
      connectCanva: "ربط حساب Canva",
      reconnectCanva: "إعادة ربط Canva",
      canvaSetupFirst: "أعدّ تطبيق Canva أولًا",
      canvaAppSetup: "إعداد تطبيق Canva",
      canvaAppConfigured: "تطبيق Canva مُعدّ",
      canvaAppIntro: "يشترط Canva إنشاء تطبيق في بوابة المطورين وتفعيل Canva MCP. انسخ بياناته هنا؛ يشفرها TaskFlow في الخادم المحلي ولا يعيد السر إلى المتصفح.",
      canvaClientId: "معرّف عميل Canva",
      canvaClientSecret: "سر عميل Canva",
      canvaRedirectUri: "سجّل رابط الرجوع هذا نفسه في Canva",
      canvaSaveCredentials: "حفظ بيانات التطبيق",
      canvaDeveloperPortal: "فتح بوابة Canva للمطورين",
      canvaDocs: "دليل إعداد Canva MCP",
      enabled: "متاح للذكاء الاصطناعي",
      disabled: "معطّل",
      encrypted: "أسرار مشفّرة",
      refresh: "تحديث الاتصالات",
      remove: "إزالة",
      chat: "افتح محادثة AI",
      localWarning: "لا يبدأ الأمر المحلي إلا بعد موافقتك. يشغّل TaskFlow البرنامج مباشرة ولا ينفّذ أوامر Shell.",
      noTools: "لم تُحمّل أدوات بعد. اختبر الاتصال بعد مراجعة المصدر.",
      website: "موقع الناشر",
      discover: "استكشف",
      connectionsTab: "اتصالاتي",
      addTab: "إضافة خادم",
      featuredTitle: "تكاملات MCP شائعة",
      featuredIntro: "اختر تكاملًا لمراجعة رابطه. لن يبدأ الاتصال قبل الحفظ والاختبار.",
      featuredBadge: "مقترح",
      setup: "مراجعة الاتصال",
      officialEndpoint: "رابط الاتصال",
      providerTitle: "اتصال واحد، ومزوّد AI الذي تختاره",
      providerIntro: "يتيح TaskFlow الأدوات المعتمدة للموديل المحدد في المحادثة. يعتمد التوافق على المزوّد المُعدّ.",
      openAi: "OpenAI / واجهة ChatGPT البرمجية",
      claude: "Claude عبر بوابة متوافقة",
      copilot: "GitHub Copilot",
      retry: "إعادة المحاولة",
      featuredCatalogNote: "رابط Canva منشور في سجل MCP. Agentwares سوق تستضيفه Higgsfield، وليس واجهة توليد الفيديو الخاصة بها.",
    };

  const savedContent = connections.length === 0
    ? <div className="mcp-empty"><PlugZap size={24} /><span>{copy.empty}</span></div>
    : <div className="mcp-connection-list">{connections.map((connection) => (
      <article className="mcp-connection-card" key={connection.id}>
        <div className="mcp-connection-main">
          <span className={`mcp-connection-state${connection.enabled ? " active" : ""}`} />
          <div>
            <h3>{connection.name}</h3>
            <p dir="ltr">{connection.transport === "stdio" ? `${connection.command} · ${connection.argument_count} args` : connection.endpoint}</p>
            <small>{connection.tool_count} {copy.tools}{connection.has_auth ? ` · ${copy.encrypted}` : ""}</small>
          </div>
        </div>
        <div className="mcp-connection-actions">
          <label className="mcp-toggle">
            <input type="checkbox" checked={connection.enabled} onChange={() => void toggleConnection(connection)} disabled={busy === connection.id || connection.tool_count === 0} />
            <span>{connection.enabled ? copy.enabled : copy.disabled}</span>
          </label>
          <button type="button" className="mcp-secondary-button" onClick={() => void testConnection(connection)} disabled={busy === connection.id || busy === `${connection.id}:credentials`}>
            {busy === connection.id ? <LoaderCircle className="mcp-spin" size={15} /> : <RefreshCw size={15} />}
            {isCanvaEndpoint(connection.endpoint)
              ? connection.canva_client_configured ? copy.reconnectCanva : copy.canvaSetupFirst
              : copy.tested}
          </button>
          <button type="button" className="mcp-icon-button danger" title={copy.remove} onClick={() => void deleteConnection(connection)} disabled={busy === connection.id}>
            <Trash2 size={16} />
          </button>
        </div>
        {isCanvaEndpoint(connection.endpoint) && <details id={`mcp-canva-setup-${connection.id}`} className="mcp-canva-setup">
          <summary>{connection.canva_client_configured ? copy.canvaAppConfigured : copy.canvaAppSetup}</summary>
          <p>{copy.canvaAppIntro}</p>
          <p>
            <a href="https://www.canva.com/developers/apps" target="_blank" rel="noreferrer">{copy.canvaDeveloperPortal}<ExternalLink size={13} /></a>
            {" · "}
            <a href="https://www.canva.dev/docs/apps/mcp/access/" target="_blank" rel="noreferrer">{copy.canvaDocs}<ExternalLink size={13} /></a>
          </p>
          <label>
            <span>{copy.canvaRedirectUri}</span>
            <code dir="ltr">{canvaCallbackUri()}</code>
          </label>
          <form className="mcp-form" onSubmit={(event) => void saveCanvaCredentials(event, connection)}>
            <label>
              <span>{copy.canvaClientId}</span>
              <input
                autoComplete="off"
                required
                value={canvaCredentials[connection.id]?.clientId ?? ""}
                onChange={(event) => setCanvaCredentials((current) => ({
                  ...current,
                  [connection.id]: { clientId: event.target.value, clientSecret: current[connection.id]?.clientSecret ?? "" },
                }))}
              />
            </label>
            <label>
              <span>{copy.canvaClientSecret}</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                value={canvaCredentials[connection.id]?.clientSecret ?? ""}
                onChange={(event) => setCanvaCredentials((current) => ({
                  ...current,
                  [connection.id]: { clientId: current[connection.id]?.clientId ?? "", clientSecret: event.target.value },
                }))}
              />
            </label>
            <div className="mcp-form-footer mcp-wide">
              <span>{english
                ? "Replacing these credentials clears the old Canva token; you will authorize again."
                : "تغيير البيانات يمسح رمز Canva القديم وستحتاج إلى الموافقة من جديد."}</span>
              <button type="submit" className="mcp-primary-button" disabled={busy === `${connection.id}:credentials`}>
                {busy === `${connection.id}:credentials` ? <LoaderCircle className="mcp-spin" size={15} /> : <Check size={15} />}
                {copy.canvaSaveCredentials}
              </button>
            </div>
          </form>
        </details>}
        {(testedTools[connection.id] ?? connection.tools).length > 0 && <details className="mcp-tool-list">
          <summary>{(testedTools[connection.id] ?? connection.tools).length} {copy.tools}</summary>
          <ul>{(testedTools[connection.id] ?? connection.tools).map((tool) => <li key={tool.name}>
            <strong>{tool.title}</strong><code dir="ltr">{tool.name}</code>
            {tool.description && <p>{tool.description}</p>}
            <details><summary>{english ? "Input schema" : "مخطط المدخلات"}</summary><pre dir="ltr">{JSON.stringify(tool.input_schema, null, 2)}</pre></details>
          </li>)}</ul>
        </details>}
      </article>
    ))}</div>;

  return (
    <main className="mcp-page" dir={english ? "ltr" : "rtl"}>
      <div className="mcp-workspace">
        <aside className="mcp-sidebar" aria-label={english ? "MCP navigation" : "تنقّل MCP"}>
          <div className="mcp-sidebar-brand"><span className="mcp-sidebar-mark"><PlugZap size={18} /></span><strong>MCP</strong><small>TaskFlow</small></div>
          <button type="button" className="mcp-sidebar-add" onClick={() => setActiveTab("add")}><Plus size={16} />{copy.addTab}</button>
          <nav className="mcp-sidebar-nav">
            <button type="button" className={activeTab === "discover" ? "active" : ""} aria-current={activeTab === "discover" ? "page" : undefined} onClick={() => setActiveTab("discover")}><Sparkles size={16} />{copy.discover}</button>
            <button type="button" className={activeTab === "connections" ? "active" : ""} aria-current={activeTab === "connections" ? "page" : undefined} onClick={() => setActiveTab("connections")}><PlugZap size={16} />{copy.connectionsTab}<span>{connections.length}</span></button>
          </nav>
          <div className="mcp-sidebar-list">
            <span>{copy.saved}</span>
            {connections.length === 0
              ? <small>{copy.empty}</small>
              : connections.slice(0, 8).map((connection) => (
                <button type="button" key={connection.id} onClick={() => setActiveTab("connections")}>
                  <i className={connection.enabled ? "online" : ""} />{connection.name}
                </button>
              ))}
          </div>
          <div className="mcp-sidebar-footer">
            <button type="button" onClick={onOpenChat}><MessageSquareText size={16} />{copy.chat}</button>
          </div>
        </aside>

        <div className="mcp-main">
          <header className="mcp-page-header">
            <div className="mcp-title-icon"><PlugZap size={21} /></div>
            <div>
              <span className="mcp-eyebrow">MODEL CONTEXT PROTOCOL</span>
              <h1>{copy.title}</h1>
              <p>{copy.intro}</p>
            </div>
            <button type="button" className="mcp-chat-button" onClick={onOpenChat}><MessageSquareText size={16} />{copy.chat}</button>
          </header>

          <aside className="mcp-safety-notice" role="note">
            <ShieldAlert size={19} />
            <p>{copy.warning}</p>
          </aside>
          {error && <div className="mcp-feedback error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => void loadConnections().catch((reason: unknown) => setError(formatMcpError(reason, english)))}>{copy.retry}</button>
          </div>}
          {notice && <p className="mcp-feedback success" role="status">{notice}</p>}

          {activeTab === "discover" && <>
            <section className="mcp-featured-section">
              <div className="mcp-section-heading">
                <div><h2>{copy.featuredTitle}</h2><p>{copy.featuredIntro}</p></div>
                <span className="mcp-featured-label">{copy.featuredBadge}</span>
              </div>
              <div className="mcp-featured-grid">
                {featuredServers.map((server) => (
                  <article className="mcp-featured-card" key={server.name}>
                    <div className={`mcp-brand-mark ${server.brand}`} aria-hidden="true">
                      {server.brand === "canva" ? <Palette size={23} /> : <Sparkles size={23} />}
                    </div>
                    <span className="mcp-featured-category">{server.category}</span>
                    <h3>{server.title}</h3>
                    <p>{server.description}</p>
                    <code dir="ltr">{server.endpoint}</code>
                    <div className="mcp-featured-footer">
                      <a href={server.website_url} target="_blank" rel="noreferrer">{copy.website}<ExternalLink size={13} /></a>
                      <button type="button" onClick={() => chooseRegistryServer(server)}>{copy.setup}</button>
                    </div>
                  </article>
                ))}
              </div>
              <p className="mcp-catalog-note">{copy.featuredCatalogNote}</p>
            </section>

            <section className="mcp-provider-strip" aria-labelledby="mcp-provider-heading">
              <div><h2 id="mcp-provider-heading">{copy.providerTitle}</h2><p>{copy.providerIntro}</p></div>
              <div className="mcp-provider-list">
                <span><Bot size={17} />{copy.openAi}</span>
                <span><MessageSquareText size={17} />{copy.claude}</span>
                <span><GitBranch size={17} />{copy.copilot}</span>
              </div>
            </section>

            <section className="mcp-panel mcp-registry-panel">
              <div className="mcp-section-heading">
                <div><h2>{copy.registryTitle}</h2><p>{copy.registryNote}</p></div>
              </div>
              <form className="mcp-registry-search" onSubmit={(event) => void searchRegistry(event)}>
                <label htmlFor="mcp-registry-search">{copy.search}</label>
                <div>
                  <Search size={17} />
                  <input id="mcp-registry-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={copy.searchPlaceholder} maxLength={100} />
                  <button type="submit" disabled={busy === "registry"}>{busy === "registry" ? <LoaderCircle className="mcp-spin" size={16} /> : copy.search}</button>
                </div>
              </form>
              {registry.length > 0
                ? <div className="mcp-registry-grid">{registry.map((server) => (
                  <article className="mcp-registry-card" key={`${server.name}-${server.endpoint}`}>
                    <RegistryMark server={server} />
                    <h3>{server.title}</h3>
                    <p>{server.description}</p>
                    <code dir="ltr">{server.endpoint}</code>
                    <footer>
                      {server.website_url && <a href={server.website_url} target="_blank" rel="noreferrer">{copy.website}<ExternalLink size={13} /></a>}
                      <button type="button" onClick={() => chooseRegistryServer(server)}>{english ? "Review endpoint" : "مراجعة الرابط"}</button>
                    </footer>
                  </article>
                ))}</div>
                : <div className="mcp-registry-empty"><Search size={18} /><span>{english ? "Search the public directory for GitHub, Canva, files, browsers, and more." : "ابحث في الدليل العام عن GitHub وCanva والملفات والمتصفحات وغيرها."}</span></div>}
            </section>
          </>}

          {activeTab === "connections" && <section className="mcp-panel">
            <div className="mcp-section-heading">
              <div><h2>{copy.saved}</h2><p>{copy.noTools}</p></div>
              <button type="button" className="mcp-icon-button" aria-label={copy.refresh} onClick={() => void loadConnections().catch((reason: unknown) => setError(formatMcpError(reason, english)))}><RefreshCw size={16} /></button>
            </div>
            {savedContent}
          </section>}

          {activeTab === "add" && <section className="mcp-panel">
            <div className="mcp-section-heading">
              <div><h2>{copy.formTitle}</h2><p>{copy.localWarning}</p></div>
            </div>
            <form className="mcp-form" onSubmit={(event) => void saveConnection(event)}>
              <label>
                <span>{copy.displayName}</span>
                <input required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label>
                <span>{copy.transport}</span>
                <select value={transport} onChange={(event) => setTransport(event.target.value as DraftTransport)}>
                  <option value="http">{copy.http}</option>
                  <option value="stdio">{copy.stdio}</option>
                </select>
              </label>
              {transport === "http" ? <>
                <label className="mcp-wide">
                  <span>{copy.endpoint}</span>
                  <input required type="url" maxLength={2000} value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="https://example.com/mcp" dir="ltr" />
                </label>
                <label className="mcp-wide">
                  <span>{copy.headers}</span>
                  <textarea rows={3} value={headersText} onChange={(event) => setHeadersText(event.target.value)} spellCheck={false} dir="ltr" />
                </label>
              </> : <>
                <label>
                  <span>{copy.command}</span>
                  <input required maxLength={500} value={command} onChange={(event) => setCommand(event.target.value)} placeholder="npx" dir="ltr" />
                </label>
                <label>
                  <span>{copy.args}</span>
                  <textarea rows={4} value={argsText} onChange={(event) => setArgsText(event.target.value)} spellCheck={false} dir="ltr" />
                </label>
                <label className="mcp-wide">
                  <span>{copy.env}</span>
                  <textarea rows={3} value={envText} onChange={(event) => setEnvText(event.target.value)} spellCheck={false} dir="ltr" />
                </label>
              </>}
              <div className="mcp-form-footer">
                <span>{transport === "stdio" ? copy.localWarning : copy.registryNote}</span>
                <button type="submit" className="mcp-primary-button" disabled={busy !== ""}>
                  {busy === "save" ? <LoaderCircle className="mcp-spin" size={16} /> : <Check size={16} />}
                  {copy.save}
                </button>
              </div>
            </form>
          </section>}
        </div>
      </div>
    </main>
  );
}
