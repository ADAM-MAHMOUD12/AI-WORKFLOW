import { useCallback, useEffect, useState } from "react";
import { Check, ExternalLink, LoaderCircle, PlugZap, RefreshCw, Search, ShieldAlert, Trash2 } from "lucide-react";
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

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await apiFetch(`${API_BASE}${path}`, { ...init, headers });
  if (!response.ok) {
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

export default function MCPConnections({ onOpenChat }: { onOpenChat: () => void }) {
  const language = useLanguage();
  const english = language === "en";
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

  const loadConnections = useCallback(async () => {
    const result = await requestJson<McpConnection[]>("/api/mcp/connections");
    setConnections(result);
  }, []);

  useEffect(() => {
    let active = true;
    void requestJson<McpConnection[]>("/api/mcp/connections").then((result) => {
      if (active) setConnections(result);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load MCP connections.");
    });
    return () => { active = false; };
  }, []);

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
      setError(reason instanceof Error ? reason.message : "Could not search the MCP registry.");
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
      setError(reason instanceof Error ? reason.message : "Could not save this MCP connection.");
    } finally {
      setBusy("");
    }
  }

  async function testConnection(connection: McpConnection) {
    const prompt = connection.transport === "stdio"
      ? (english
        ? `Start the local process "${connection.command}" with ${connection.argument_count} configured argument(s) and read its MCP tool list? Only proceed if you trust this command and its source.`
        : `هل تسمح بتشغيل "${connection.command}" محليًا مع ${connection.argument_count} من المعاملات المحفوظة لقراءة أدوات MCP؟ وافق فقط إذا كنت تثق بالأمر ومصدره.`)
      : (english
        ? `Connect to ${connection.endpoint} and read its MCP tool list? This sends a request to an external service.`
        : `هل تسمح بالاتصال بـ ${connection.endpoint} لقراءة أدوات MCP؟ سيُرسل طلب إلى خدمة خارجية.`);
    if (!window.confirm(prompt)) return;
    setBusy(connection.id);
    setError("");
    setNotice("");
    try {
      const result = await requestJson<{ tools: McpTool[] }>(`/api/mcp/connections/${connection.id}/test`, {
        method: "POST",
        body: JSON.stringify({ confirmed: true }),
      });
      setTestedTools((current) => ({ ...current, [connection.id]: result.tools }));
      await loadConnections();
      setNotice(english
        ? `Connected to ${connection.name}. ${result.tools.length} tools are available to AI after approval.`
        : `تم الاتصال بـ ${connection.name}. أصبحت ${result.tools.length} أداة متاحة للذكاء الاصطناعي بعد موافقتك.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not connect to this MCP server.");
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
      setError(reason instanceof Error ? reason.message : "Could not update this connection.");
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
      setError(reason instanceof Error ? reason.message : "Could not remove this connection.");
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
      enabled: "Available to AI",
      disabled: "Disabled",
      encrypted: "encrypted credentials",
      refresh: "Refresh connections",
      remove: "Remove",
      chat: "Open AI chat",
      localWarning: "A local command starts only after confirmation. TaskFlow launches the executable directly; it does not run shell commands.",
      noTools: "No tools have been loaded. Test this connection after reviewing its source.",
      website: "Publisher site",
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
      enabled: "متاح للذكاء الاصطناعي",
      disabled: "معطّل",
      encrypted: "أسرار مشفّرة",
      refresh: "تحديث الاتصالات",
      remove: "إزالة",
      chat: "افتح محادثة AI",
      localWarning: "لا يبدأ الأمر المحلي إلا بعد موافقتك. يشغّل TaskFlow البرنامج مباشرة ولا ينفّذ أوامر Shell.",
      noTools: "لم تُحمّل أدوات بعد. اختبر الاتصال بعد مراجعة المصدر.",
      website: "موقع الناشر",
    };

  return (
    <main className="mcp-page" dir={english ? "ltr" : "rtl"}>
      <header className="mcp-page-header">
        <div className="mcp-title-icon"><PlugZap size={22} /></div>
        <div>
          <span className="mcp-eyebrow">MODEL CONTEXT PROTOCOL</span>
          <h1>{copy.title}</h1>
          <p>{copy.intro}</p>
        </div>
        <button type="button" className="mcp-chat-button" onClick={onOpenChat}>{copy.chat}</button>
      </header>

      <aside className="mcp-safety-notice" role="note">
        <ShieldAlert size={20} />
        <p>{copy.warning}</p>
      </aside>
      {error && <p className="mcp-feedback error" role="alert">{error}</p>}
      {notice && <p className="mcp-feedback success" role="status">{notice}</p>}

      <section className="mcp-panel">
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
      </section>

      <section className="mcp-panel">
        <div className="mcp-section-heading">
          <div><h2>{copy.saved}</h2><p>{copy.noTools}</p></div>
          <button type="button" className="mcp-icon-button" aria-label={copy.refresh} onClick={() => void loadConnections().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not refresh."))}>
            <RefreshCw size={16} />
          </button>
        </div>
        {connections.length === 0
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
                <button type="button" className="mcp-secondary-button" onClick={() => void testConnection(connection)} disabled={busy === connection.id}>
                  {busy === connection.id ? <LoaderCircle className="mcp-spin" size={15} /> : <RefreshCw size={15} />}
                  {copy.tested}
                </button>
                <button type="button" className="mcp-icon-button danger" title={copy.remove} onClick={() => void deleteConnection(connection)} disabled={busy === connection.id}>
                  <Trash2 size={16} />
                </button>
              </div>
              {(testedTools[connection.id] ?? connection.tools).length > 0 && <details className="mcp-tool-list">
                <summary>{(testedTools[connection.id] ?? connection.tools).length} {copy.tools}</summary>
                <ul>{(testedTools[connection.id] ?? connection.tools).map((tool) => <li key={tool.name}>
                  <strong>{tool.title}</strong><code dir="ltr">{tool.name}</code>
                  {tool.description && <p>{tool.description}</p>}
                  <details><summary>{english ? "Input schema" : "مخطط المدخلات"}</summary><pre dir="ltr">{JSON.stringify(tool.input_schema, null, 2)}</pre></details>
                </li>)}</ul>
              </details>}
            </article>
          ))}</div>}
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
        {registry.length > 0 && <div className="mcp-registry-grid">{registry.map((server) => (
          <article className="mcp-registry-card" key={`${server.name}-${server.endpoint}`}>
            <h3>{server.title}</h3>
            <p>{server.description}</p>
            <code dir="ltr">{server.endpoint}</code>
            <footer>
              {server.website_url && <a href={server.website_url} target="_blank" rel="noreferrer">{copy.website}<ExternalLink size={13} /></a>}
              <button type="button" onClick={() => chooseRegistryServer(server)}>{english ? "Use endpoint" : "استخدم الرابط"}</button>
            </footer>
          </article>
        ))}</div>}
      </section>
    </main>
  );
}
