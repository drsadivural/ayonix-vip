/**
 * Text the Settings page adds, in the console's five languages.
 *
 * It stays with the page, which loads on demand, rather than in src/locales:
 * those files are part of the bundle every visitor downloads before the
 * sign-in form appears (scripts/bundle-budget.mjs). The labels the page shares
 * with the rest of the console (settings.*) stay where they are.
 */
import { useCallback, useMemo } from "react";
import { useI18n, type Locale } from "@/contexts/I18nContext";

const en = {
  subtitle: "Manage your Ayonix FRS system, devices and security.",
  search: "Search settings",
  noMatch: "No settings match “{query}”.",
  clearSearch: "Clear search",
  groupSystem: "System & preferences",
  groupDevices: "Devices & cameras",
  groupRecognition: "Recognition & privacy",
  groupAccess: "Access & security",
  gateways: "Camera Gateways",
  gatewaysSub: "Install, pair, and manage gateways",
  enterprise: "Enterprise",
  viewLicense: "View license",
  activateLicense: "Activate license",
  "days.one": "day remaining",
  "days.other": "days remaining",
  noExpiry: "No expiry date",
  expiredOn: "Expired on {date}",
  trial: "Free test",
  expired: "Expired",
  invalid: "Invalid",
  notActivated: "Not activated",
  unreachable: "Could not be checked",
  noLicense: "No license has been activated",
  notValid: "This license key is not valid",
  checkingAgain: "The server is checking it again",
  back: "Settings",
  backLabel: "Back to Settings",
  matching: "Matching",
  display: "On-screen display",
  strictValidation: "Strict validation",
  manageUsers: "Manage users",
  rolesIntro: "Everyone in your company has one of these roles. Administrators give and change roles on the Users page.",
  saved: "Settings saved",
  learning: "Learning from cameras",
  learnFromCameras: "Collect faces from sure camera matches for review",
  learnFromCamerasHint:
    "When a camera recognises someone with high confidence, that face is kept and offered to their template. It waits under Enrolment → Review until someone allowed to approve enrolments accepts it; only then does the template learn it. The latest few are kept per enrolment photo; an administrator can make a person's template forget them.",
  learnAdminOnly: "Only an administrator can change this.",
  learnOn: "Learning from cameras is on",
  learnOff: "Learning from cameras is off",
  theme: "Theme",
  maskedFaces: "Masked faces",
  maskedFacesHint:
    "A face in a mask, or with a cap or visor across the eyes, is also compared with a masked and a visor-cut version of each enrolment photo, made by the recognition engine, at a stricter threshold. New photos get them when they are enrolled; prepare the photos enrolled before.",
  maskedReady: "{prepared} of {total} enrolment photos prepared",
  maskedPreparing: "Preparing… {prepared} of {total}",
  maskedPrepare: "Prepare now",
  maskedStop: "Stop",
  maskedAllReady: "All enrolment photos are prepared.",
  maskedUnsupported: "The recognition engine on this server does not make these versions yet: it needs updating.",
};

export type SettingsTextKey = keyof typeof en;
type Dictionary = Partial<Record<SettingsTextKey | `days.${Intl.LDMLPluralRule}`, string>>;

const ja: Dictionary = {
  subtitle: "Ayonix FRS のシステム、デバイス、セキュリティを管理します。",
  search: "設定を検索",
  noMatch: "「{query}」に一致する設定はありません。",
  clearSearch: "検索をクリア",
  groupSystem: "システムと環境設定",
  groupDevices: "デバイスとカメラ",
  groupRecognition: "認識とプライバシー",
  groupAccess: "アクセスとセキュリティ",
  gateways: "カメラゲートウェイ",
  gatewaysSub: "ゲートウェイのインストール、ペアリング、管理",
  viewLicense: "ライセンスを表示",
  activateLicense: "ライセンスを有効化",
  "days.other": "日残り",
  noExpiry: "有効期限なし",
  expiredOn: "{date} に期限切れ",
  trial: "無料トライアル",
  expired: "期限切れ",
  invalid: "無効",
  notActivated: "未有効化",
  unreachable: "確認できませんでした",
  noLicense: "ライセンスが有効化されていません",
  notValid: "このライセンスキーは無効です",
  checkingAgain: "サーバーが再確認しています",
  back: "設定",
  backLabel: "設定に戻る",
  matching: "照合",
  learning: "カメラからの学習",
  learnFromCameras: "確実なカメラ照合の顔をレビュー用に収集する",
  learnFromCamerasHint:
    "カメラが高い信頼度で人物を認識すると、その顔が保存され、テンプレートへの追加候補になります。登録の承認権限を持つ人が「登録 → レビュー」で承認するまで待機し、承認後にのみテンプレートに学習されます。登録写真ごとに最新の数件が保持され、管理者は人物ごとに学習内容を消去できます。",
  learnAdminOnly: "この設定を変更できるのは管理者のみです。",
  learnOn: "カメラからの学習はオンです",
  learnOff: "カメラからの学習はオフです",
  maskedFaces: "マスク着用の顔",
  maskedFacesHint:
    "マスクを着けた顔や、帽子・バイザーが目にかかった顔は、認識エンジンが作る各登録写真のマスク版・バイザー版とも、より厳しいしきい値で照合されます。新しい写真は登録時に作成されます。以前に登録した写真はここで準備してください。",
  maskedReady: "登録写真 {total} 件中 {prepared} 件を準備済み",
  maskedPreparing: "準備中… {total} 件中 {prepared} 件",
  maskedPrepare: "今すぐ準備",
  maskedStop: "停止",
  maskedAllReady: "すべての登録写真の準備が完了しています。",
  maskedUnsupported: "このサーバーの認識エンジンはまだこの機能に対応していません。更新が必要です。",
  display: "画面表示",
  strictValidation: "厳格な検証",
  manageUsers: "ユーザーを管理",
  rolesIntro: "社内の全員がいずれかの役割を持ちます。役割の付与と変更は、管理者が「ユーザー」ページで行います。",
  saved: "設定を保存しました",
  theme: "テーマ",
};

const ar: Dictionary = {
  subtitle: "إدارة نظام Ayonix FRS والأجهزة والأمان.",
  search: "البحث في الإعدادات",
  noMatch: "لا توجد إعدادات تطابق «{query}».",
  clearSearch: "مسح البحث",
  groupSystem: "النظام والتفضيلات",
  groupDevices: "الأجهزة والكاميرات",
  groupRecognition: "التعرّف والخصوصية",
  groupAccess: "الوصول والأمان",
  gateways: "بوابات الكاميرات",
  gatewaysSub: "تثبيت البوابات وإقرانها وإدارتها",
  viewLicense: "عرض الترخيص",
  activateLicense: "تفعيل الترخيص",
  "days.zero": "يوم متبقٍ",
  "days.one": "يوم متبقٍ",
  "days.two": "يومان متبقيان",
  "days.few": "أيام متبقية",
  "days.many": "يومًا متبقيًا",
  "days.other": "يوم متبقٍ",
  noExpiry: "بلا تاريخ انتهاء",
  expiredOn: "انتهى في {date}",
  trial: "تجربة مجانية",
  expired: "منتهٍ",
  invalid: "غير صالح",
  notActivated: "غير مفعّل",
  unreachable: "تعذّر التحقق",
  noLicense: "لم يتم تفعيل أي ترخيص",
  notValid: "مفتاح الترخيص هذا غير صالح",
  checkingAgain: "يعيد الخادم التحقق منه",
  back: "الإعدادات",
  backLabel: "العودة إلى الإعدادات",
  matching: "المطابقة",
  learning: "التعلم من الكاميرات",
  learnFromCameras: "جمع الوجوه من مطابقات الكاميرا المؤكدة للمراجعة",
  learnFromCamerasHint:
    "عندما تتعرّف كاميرا على شخص بثقة عالية، يُحفظ ذلك الوجه ويُقترح على قالبه. ينتظر في «التسجيل ← المراجعة» إلى أن يقبله شخص مخوَّل باعتماد التسجيلات، وعندها فقط يتعلّمه القالب. يُحتفظ بأحدث بضعة وجوه لكل صورة تسجيل، ويمكن للمسؤول أن يجعل قالب الشخص ينساها.",
  learnAdminOnly: "يمكن للمسؤول فقط تغيير هذا الإعداد.",
  learnOn: "التعلم من الكاميرات مُفعّل",
  learnOff: "التعلم من الكاميرات متوقف",
  maskedFaces: "الوجوه المقنّعة",
  maskedFacesHint:
    "يُقارَن الوجه المرتدي لكمامة، أو الذي تغطي قبعة أو حاجب شمس عينيه، أيضًا بنسخة مقنّعة وأخرى مقطوعة الأعلى من كل صورة تسجيل يصنعها محرك التعرّف، وبعتبة أشد. تحصل الصور الجديدة عليها عند تسجيلها؛ جهّز هنا الصور المسجّلة من قبل.",
  maskedReady: "تم تجهيز {prepared} من {total} صورة تسجيل",
  maskedPreparing: "جارٍ التجهيز… {prepared} من {total}",
  maskedPrepare: "جهّز الآن",
  maskedStop: "إيقاف",
  maskedAllReady: "تم تجهيز كل صور التسجيل.",
  maskedUnsupported: "محرك التعرّف على هذا الخادم لا يصنع هذه النسخ بعد: يحتاج إلى تحديث.",
  display: "العرض على الشاشة",
  strictValidation: "التحقق الصارم",
  manageUsers: "إدارة المستخدمين",
  rolesIntro: "لكل شخص في شركتك دور واحد من هذه الأدوار. يمنح المسؤولون الأدوار ويغيّرونها في صفحة المستخدمين.",
  saved: "تم حفظ الإعدادات",
  theme: "المظهر",
};

const es: Dictionary = {
  subtitle: "Administre su sistema Ayonix FRS, sus dispositivos y la seguridad.",
  search: "Buscar en la configuración",
  noMatch: "Ningún ajuste coincide con «{query}».",
  clearSearch: "Borrar búsqueda",
  groupSystem: "Sistema y preferencias",
  groupDevices: "Dispositivos y cámaras",
  groupRecognition: "Reconocimiento y privacidad",
  groupAccess: "Acceso y seguridad",
  gateways: "Puertas de enlace de cámaras",
  gatewaysSub: "Instalar, emparejar y administrar puertas de enlace",
  viewLicense: "Ver licencia",
  activateLicense: "Activar licencia",
  "days.one": "día restante",
  "days.other": "días restantes",
  noExpiry: "Sin fecha de vencimiento",
  expiredOn: "Venció el {date}",
  trial: "Prueba gratuita",
  expired: "Vencida",
  invalid: "No válida",
  notActivated: "No activada",
  unreachable: "No se pudo comprobar",
  noLicense: "No se ha activado ninguna licencia",
  notValid: "Esta clave de licencia no es válida",
  checkingAgain: "El servidor la está comprobando de nuevo",
  back: "Configuración",
  backLabel: "Volver a Configuración",
  matching: "Coincidencia",
  learning: "Aprendizaje desde cámaras",
  learnFromCameras: "Recoger rostros de coincidencias seguras de cámara para revisión",
  learnFromCamerasHint:
    "Cuando una cámara reconoce a alguien con alta confianza, ese rostro se guarda y se propone para su plantilla. Espera en Registro → Revisión hasta que alguien autorizado a aprobar registros lo acepte; solo entonces la plantilla lo aprende. Se conservan los más recientes de cada foto de registro; un administrador puede hacer que la plantilla de una persona los olvide.",
  learnAdminOnly: "Solo un administrador puede cambiar esto.",
  learnOn: "El aprendizaje desde cámaras está activado",
  learnOff: "El aprendizaje desde cámaras está desactivado",
  maskedFaces: "Rostros con mascarilla",
  maskedFacesHint:
    "Un rostro con mascarilla, o con una gorra o visera sobre los ojos, también se compara con una versión con mascarilla y otra recortada por arriba de cada foto de registro, hechas por el motor de reconocimiento, con un umbral más estricto. Las fotos nuevas las reciben al registrarse; prepare aquí las registradas antes.",
  maskedReady: "{prepared} de {total} fotos de registro preparadas",
  maskedPreparing: "Preparando… {prepared} de {total}",
  maskedPrepare: "Preparar ahora",
  maskedStop: "Detener",
  maskedAllReady: "Todas las fotos de registro están preparadas.",
  maskedUnsupported: "El motor de reconocimiento de este servidor aún no crea estas versiones: necesita actualizarse.",
  display: "Visualización en pantalla",
  strictValidation: "Validación estricta",
  manageUsers: "Administrar usuarios",
  rolesIntro: "Cada persona de su empresa tiene uno de estos roles. Los administradores asignan y cambian los roles en la página Usuarios.",
  saved: "Configuración guardada",
  theme: "Tema",
};

const ru: Dictionary = {
  subtitle: "Управляйте системой Ayonix FRS, устройствами и безопасностью.",
  search: "Поиск настроек",
  noMatch: "Нет настроек, соответствующих «{query}».",
  clearSearch: "Очистить поиск",
  groupSystem: "Система и параметры",
  groupDevices: "Устройства и камеры",
  groupRecognition: "Распознавание и конфиденциальность",
  groupAccess: "Доступ и безопасность",
  gateways: "Шлюзы камер",
  gatewaysSub: "Установка, сопряжение и управление шлюзами",
  viewLicense: "Открыть лицензию",
  activateLicense: "Активировать лицензию",
  "days.one": "день остался",
  "days.few": "дня осталось",
  "days.many": "дней осталось",
  "days.other": "дня осталось",
  noExpiry: "Без срока действия",
  expiredOn: "Истекла {date}",
  trial: "Бесплатный тест",
  expired: "Истекла",
  invalid: "Недействительна",
  notActivated: "Не активирована",
  unreachable: "Не удалось проверить",
  noLicense: "Лицензия не активирована",
  notValid: "Этот лицензионный ключ недействителен",
  checkingAgain: "Сервер проверяет её снова",
  back: "Настройки",
  backLabel: "Назад к настройкам",
  matching: "Сопоставление",
  learning: "Обучение по камерам",
  learnFromCameras: "Собирать лица из уверенных совпадений с камер для проверки",
  learnFromCamerasHint:
    "Когда камера узнаёт человека с высокой уверенностью, это лицо сохраняется и предлагается для его шаблона. Оно ждёт в разделе «Регистрация → Проверка», пока его не примет тот, кому разрешено утверждать регистрации; только тогда шаблон его запоминает. Для каждой фотографии регистрации хранятся последние несколько лиц; администратор может заставить шаблон человека их забыть.",
  learnAdminOnly: "Изменить это может только администратор.",
  learnOn: "Обучение по камерам включено",
  learnOff: "Обучение по камерам выключено",
  maskedFaces: "Лица в масках",
  maskedFacesHint:
    "Лицо в маске или с козырьком, кепкой поперёк глаз сравнивается также с версией каждой фотографии регистрации в маске и с затемнённым верхом, созданными системой распознавания, по более строгому порогу. Новые фотографии получают их при регистрации; подготовьте здесь фотографии, зарегистрированные раньше.",
  maskedReady: "Подготовлено {prepared} из {total} фотографий регистрации",
  maskedPreparing: "Подготовка… {prepared} из {total}",
  maskedPrepare: "Подготовить",
  maskedStop: "Остановить",
  maskedAllReady: "Все фотографии регистрации подготовлены.",
  maskedUnsupported: "Система распознавания на этом сервере пока не создаёт такие версии: её нужно обновить.",
  display: "Отображение на экране",
  strictValidation: "Строгая проверка",
  manageUsers: "Управление пользователями",
  rolesIntro: "У каждого сотрудника вашей компании одна из этих ролей. Администраторы назначают и меняют роли на странице «Пользователи».",
  saved: "Настройки сохранены",
  theme: "Тема",
};

const DICTIONARIES: Record<Locale, Dictionary> = { en, ja, ar, es, ru };

export interface SettingsText {
  (key: SettingsTextKey, vars?: Record<string, string>): string;
  /** "3,650 days remaining" without the number: the words for `n` days, in the language's plural form. */
  daysRemaining: (n: number) => string;
  /** A number as the language writes it: 3,650 / 3.650 / 3 650. */
  number: (n: number) => string;
  /** A date as the language writes it. */
  date: (iso: string) => string;
}

/** The page's own text in the console's language, falling back to English. */
export function useSettingsText(): SettingsText {
  const { locale } = useI18n();
  const lookup = useCallback(
    (key: string, vars?: Record<string, string>) => {
      const dict = DICTIONARIES[locale] as Record<string, string | undefined>;
      let s = dict[key] ?? (en as Record<string, string>)[key] ?? key;
      for (const [name, value] of Object.entries(vars ?? {})) s = s.split(`{${name}}`).join(value);
      return s;
    },
    [locale],
  );
  return useMemo(() => {
    const plural = new Intl.PluralRules(locale);
    const numbers = new Intl.NumberFormat(locale);
    const dates = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" });
    const text = ((key: SettingsTextKey, vars?: Record<string, string>) => lookup(key, vars)) as SettingsText;
    text.daysRemaining = (n) => {
      const dict = DICTIONARIES[locale] as Record<string, string | undefined>;
      return dict[`days.${plural.select(n)}`] ?? dict["days.other"] ?? en["days.other"];
    };
    text.number = (n) => numbers.format(n);
    text.date = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? iso : dates.format(d);
    };
    return text;
  }, [locale, lookup]);
}
