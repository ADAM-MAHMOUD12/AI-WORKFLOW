# Changelog

Notable changes to AI TaskFlow are documented here. This changelog is bilingual so
the release overview is accessible to both Arabic- and English-speaking users.

## [Unreleased] - 2026-12-02

> This release has not been assigned a semantic version or Git tag.

### Highlights

- **AI-assisted microcontroller development:** Added an account-scoped firmware
  workspace with a multi-file C++ editor, provider-backed code proposals, Arduino
  CLI board and library workflows, compilation, upload, serial monitoring, and
  explicit approval gates for hardware and package operations.
- **MCP connections:** Added account-scoped MCP server management for remote HTTP
  and local stdio connections, a searchable registry, encrypted connection
  secrets, and per-operation user confirmation. Hosted deployments support remote
  HTTP connections only.
- **More reliable creative workflows:** Improved OpenFilm timeline compatibility,
  motion-scene timing and validation, licensed icon discovery, voice-over
  generation, and focused AI repair of invalid output instead of replacing an
  entire document.
- **Download visibility:** Added shared progress reporting for supported model,
  voice, editor, Arduino CLI, and package downloads.
- **Consistent interface:** Applied a restrained dark visual system across the
  application while retaining RTL support and the dedicated workspaces required
  by specialist editors.
- **Hosted edition updates:** Aligned the Vercel application and backend with the
  account, AI, MCP, Telegram, and hosted-editor changes where those capabilities
  are supported.

### Safety and compatibility

- Firmware compile/upload and third-party package installation remain explicit
  user actions. MCP tests and tool calls also require confirmation.
- Microcontroller hardware access and local MCP stdio servers require the local
  desktop backend; remote hosted deployments cannot access a user's USB devices
  or launch local processes.
- AI output is presented for review where applicable. Validation and repair
  workflows reduce common formatting errors but do not guarantee that generated
  code, plans, or media are correct.
- Keep provider credentials and local environment files out of source control.
  See [Privacy and data](README.md#الخصوصية-والبيانات) and the
  [backend guide](backend/README.md).

### التغييرات بالعربية

- **برمجة المتحكمات الدقيقة بالذكاء الاصطناعي:** إضافة مساحة عمل مستقلة لكل
  حساب لتحرير ملفات C++ متعددة، ومراجعة اقتراحات المزوّد، وإدارة البوردات
  والمكتبات عبر Arduino CLI، والبناء والرفع ومراقبة المنفذ التسلسلي، مع تأكيد
  صريح قبل عمليات الجهاز أو تثبيت الحزم.
- **اتصالات MCP:** إضافة إدارة خوادم MCP البعيدة عبر HTTP والمحلية عبر `stdio`،
  وسجل قابل للبحث، وتشفير أسرار الاتصال، وتأكيد المستخدم قبل الاختبار أو تنفيذ
  الأدوات. النشر المستضاف يدعم الاتصالات البعيدة فقط.
- **تحسين إنشاء المحتوى:** تحسين التوافق مع Timeline في OpenFilm، وتوقيت المشاهد
  والتحقق منها، والبحث عن الأيقونات المرخّصة، وإنشاء التعليق الصوتي، وإصلاح
  الجزء المتأثر من مخرجات AI بدل استبدال المستند كاملًا.
- **متابعة التنزيلات:** إضافة لوحة موحّدة لتقدم تنزيل النماذج والأصوات والمحرر
  وArduino CLI والحزم المدعومة.
- **هوية بصرية موحّدة:** تطبيق مظهر داكن هادئ على أقسام التطبيق مع الحفاظ على
  دعم RTL ومساحات العمل المتخصصة.
- **تحديث النسخة المستضافة:** مواءمة تطبيق Vercel والباكند مع تحديثات الحسابات
  والذكاء الاصطناعي وMCP وTelegram والمحررات المستضافة حيثما تدعمها البيئة.

### الأمان والتوافق

- يظل بناء البرامج الثابتة ورفعها وتثبيت الحزم الخارجية إجراءات صريحة من
  المستخدم. كما يتطلب اختبار MCP واستدعاء الأدوات موافقة منفصلة.
- يتطلب الوصول إلى الأجهزة وخوادم MCP المحلية تشغيل الباكند المكتبي؛ لا يمكن
  للنشر المستضاف الوصول إلى USB لدى المستخدم أو تشغيل عمليات محلية.
- تعرض مسارات العمل مخرجات AI للمراجعة حيثما ينطبق ذلك. تقلل آليات التحقق
  والإصلاح الأخطاء الشائعة لكنها لا تضمن صحة الشيفرة أو الخطط أو الوسائط.
- لا تضع بيانات الاعتماد أو ملفات البيئة المحلية في المستودع. راجع
  [الخصوصية والبيانات](README.md#الخصوصية-والبيانات) و
  [دليل الباكند](backend/README.md).
