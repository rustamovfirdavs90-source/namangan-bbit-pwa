import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  createCloudTask,
  deleteCloudTask,
  fetchDistricts,
  fetchProfile,
  fetchTasks as fetchCloudTasks,
  getSession,
  onAuthChange,
  signInWithPassword,
  signOutCloud,
  updateCloudTask,
} from "./supabase";

/* ------------------------------------------------------------------ */
/*  Domolar                                                            */
/* ------------------------------------------------------------------ */

const STORE_KEY = "rtt_nazorat_tasks_v1";
const SYNC_URL_KEY = "rtt_nazorat_sync_url_v1";
const SYNC_LAST_KEY = "rtt_nazorat_sync_last_v1";
const AUTO_SYNC_KEY = "rtt_nazorat_autosync_v1";
const STORAGE_CFG_KEY = "rtt_nazorat_storage_v1";
const MDO_STORE_KEY = "rtt_nazorat_mdo_v1";
const ADMIN_PIN_KEY = "rtt_nazorat_admin_pin_v1";
const ADMIN_UNLOCK_KEY = "rtt_nazorat_admin_unlock_v1";
const ADMIN_UNLOCK_MS = 15 * 60 * 1000;
const PIN_MAX = 6;
const PIN_PATTERN = /^\d{4,6}$/;

/* ------------------------------------------------------------------ */
/*  Fayllar                                                            */
/* ------------------------------------------------------------------ */

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const FILE_LIMIT_MESSAGE = "Fayl hajmi 10 MB dan oshmasligi kerak (maksimum 10 MB).";
const FILE_TYPES = ["pdf", "docx", "xlsx", "png", "jpg", "jpeg", "zip"];
const FILE_ACCEPT = ".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.zip";
const PREVIEW_TYPES = ["png", "jpg", "jpeg", "pdf"];
const IMAGE_TYPES = ["png", "jpg", "jpeg"];
const IMAGE_ACCEPT = ".png,.jpg,.jpeg";

const MDO_TYPES = [
  "Direktor biriktirish",
  "Bolani chiqarish",
  "Xodim ma'lumotini to'g'irlash",
  "Bola ma'lumotini to'g'irlash",
  "Avtomatni yoqish/o'chirish",
  "0 guruhni o'chirish",
  "Boshqa",
];
const MDO_STATUSES = ["Yangi", "Jarayonda", "Bajarildi"];
const MDO_STATUS_META = {
  Yangi: "bg-sky-50 text-sky-700 ring-sky-200",
  Jarayonda: "bg-amber-50 text-amber-700 ring-amber-200",
  Bajarildi: "bg-emerald-50 text-emerald-700 ring-emerald-200",
};

const newFileId = () => `f-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const fileExt = (name = "") => {
  const parts = String(name).toLowerCase().split(".");
  return parts.length > 1 ? parts.pop() : "";
};

const formatBytes = (bytes) => {
  const size = Number(bytes) || 0;
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
};

const fmtStamp = (iso) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "—";
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
};

const canPreviewFile = (file) => PREVIEW_TYPES.includes(String(file.ext || "").toLowerCase());

const normalizeFile = (raw) => {
  const f = raw && typeof raw === "object" ? raw : {};
  const name = String(f.name || "").trim();
  if (!name) return null;
  return {
    id: String(f.id || newFileId()),
    name,
    size: Number(f.size) || 0,
    type: String(f.type || ""),
    ext: String(f.ext || fileExt(name)).toLowerCase(),
    direction: f.direction === "in" ? "in" : "out",
    uploadedAt: f.uploadedAt || new Date().toISOString(),
    storage: ["local", "memory", "supabase"].includes(f.storage) ? f.storage : "local",
    url: String(f.url || ""),
    district: String(f.district || ""),
    note: String(f.note || ""),
  };
};

/* Metadata birlashadi (id bo'yicha), shunda updatedAt merji fayllarni yo'qotmaydi. */
const mergeFileLists = (newer = [], older = []) => {
  const map = new Map();
  [...newer, ...older].forEach((file) => {
    const clean = normalizeFile(file);
    if (clean && !map.has(clean.id)) map.set(clean.id, clean);
  });
  return [...map.values()];
};

/* Bloblar IndexedDB da; imkoni bo'lmasa sessiya xotirasida. */
const BLOB_DB = "nazorat-files";
const memoryBlobs = new Map();
let blobDbPromise = null;

const openBlobDb = () => {
  if (blobDbPromise) return blobDbPromise;
  blobDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("indexedDB yo'q"));
      return;
    }
    const request = indexedDB.open(BLOB_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("blobs");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(() => null);
  return blobDbPromise;
};

const saveBlob = async (id, blob) => {
  const db = await openBlobDb();
  if (!db) {
    memoryBlobs.set(id, blob);
    return "memory";
  }
  return new Promise((resolve) => {
    const tx = db.transaction("blobs", "readwrite");
    tx.objectStore("blobs").put(blob, id);
    tx.oncomplete = () => resolve("local");
    tx.onerror = () => {
      memoryBlobs.set(id, blob);
      resolve("memory");
    };
  });
};

const getBlob = async (id) => {
  if (memoryBlobs.has(id)) return memoryBlobs.get(id);
  const db = await openBlobDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction("blobs", "readonly");
    const request = tx.objectStore("blobs").get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
};

const removeBlob = async (id) => {
  memoryBlobs.delete(id);
  const db = await openBlobDb();
  if (!db) return;
  const tx = db.transaction("blobs", "readwrite");
  tx.objectStore("blobs").delete(id);
};

const DISTRICTS = [
  "Namangan shahri",
  "Davlatobod tumani",
  "Yangi Namangan tumani",
  "Chortoq tumani",
  "Chust tumani",
  "Kosonsoy tumani",
  "Mingbuloq tumani",
  "Namangan tumani",
  "Norin tumani",
  "Pop tumani",
  "To'raqo'rg'on tumani",
  "Uchqo'rg'on tumani",
  "Uychi tumani",
  "Yangiqo'rg'on tumani",
];
const ALL_DISTRICTS_LABEL = "Barcha tumanlar";
const LEGACY_DISTRICTS = {
  Kosonsoy: "Kosonsoy tumani",
  Pop: "Pop tumani",
  Chortoq: "Chortoq tumani",
  Norin: "Norin tumani",
  "Uchqo'rg'on": "Uchqo'rg'on tumani",
};

/* Bo'sh ro'yxat = "Barcha tumanlar". Eski `district` maydoni avtomatik ko'chiriladi. */
const normalizeDistricts = (raw, legacy) => {
  const source = Array.isArray(raw) ? raw : legacy ? [LEGACY_DISTRICTS[legacy] || legacy] : [];
  const list = source.map((d) => String(d || "").trim()).filter((d) => DISTRICTS.includes(d));
  return [...new Set(list)];
};

const districtsLabel = (task) =>
  task?.districts?.length ? task.districts.join(", ") : ALL_DISTRICTS_LABEL;

const targetsDistrict = (task, name) =>
  !task?.districts?.length || task.districts.includes(name);

const CATEGORIES = [
  "ERP",
  "eMaktab.uz",
  "mdo.uz",
  "Texnika hisobi",
  "Kiberxavfsizlik",
  "Hujjat/Hisobot",
];

const STATUSES = ["Yangi", "Jarayonda", "Kutilmoqda", "Muddati o'tgan", "Bajarildi"];
const PRIORITIES = ["Yuqori", "O'rta", "Past"];
const ALL = "Barchasi";

const STATUS_META = {
  Yangi: {
    badge: "bg-sky-50 text-sky-700 ring-sky-200",
    dot: "bg-sky-500",
    bar: "bg-sky-500",
    soft: "bg-sky-50/70",
  },
  Jarayonda: {
    badge: "bg-indigo-50 text-indigo-700 ring-indigo-200",
    dot: "bg-indigo-500",
    bar: "bg-indigo-500",
    soft: "bg-indigo-50/60",
  },
  Kutilmoqda: {
    badge: "bg-amber-50 text-amber-700 ring-amber-200",
    dot: "bg-amber-500",
    bar: "bg-amber-500",
    soft: "bg-amber-50/60",
  },
  "Muddati o'tgan": {
    badge: "bg-rose-50 text-rose-700 ring-rose-200",
    dot: "bg-rose-500",
    bar: "bg-rose-500",
    soft: "bg-rose-50/60",
  },
  Bajarildi: {
    badge: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    dot: "bg-emerald-500",
    bar: "bg-emerald-500",
    soft: "bg-emerald-50/60",
  },
};

const PRIORITY_META = {
  Yuqori: "bg-rose-50 text-rose-600 ring-rose-200",
  "O'rta": "bg-amber-50 text-amber-700 ring-amber-200",
  Past: "bg-slate-100 text-slate-600 ring-slate-200",
};

const MONTHS = [
  "yanvar", "fevral", "mart", "aprel", "may", "iyun",
  "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr",
];

/* ------------------------------------------------------------------ */
/*  Yordamchi funksiyalar                                              */
/* ------------------------------------------------------------------ */

const pad = (n) => String(n).padStart(2, "0");

const toKey = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const addDays = (n) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return toKey(d);
};

const todayKey = () => toKey(new Date());

const parseKey = (k) => {
  const [y, m, d] = String(k || "").split("-").map(Number);
  if (!y || !m || !d) return new Date(NaN);
  return new Date(y, m - 1, d, 12);
};

const fmtDate = (k) => {
  if (!k) return "—";
  const [y, m, d] = String(k).split("-");
  return `${d}.${m}.${y}`;
};

const fmtLong = (d = new Date()) => `${d.getDate()}-${MONTHS[d.getMonth()]}, ${d.getFullYear()}`;

const daysLeft = (k) => {
  const a = parseKey(k);
  if (Number.isNaN(a.getTime())) return 0;
  return Math.round((a - parseKey(todayKey())) / 86400000);
};

const isOverdue = (t) =>
  t.status !== "Bajarildi" &&
  (t.status === "Muddati o'tgan" || daysLeft(t.deadline) < 0);

const isDueToday = (t) => t.deadline === todayKey() && t.status !== "Bajarildi";

const deadlineInfo = (t) => {
  const dl = daysLeft(t.deadline);
  if (t.status === "Bajarildi") return { text: "Yakunlangan", cls: "text-slate-400" };
  if (dl < 0) return { text: `${Math.abs(dl)} kun kechikdi`, cls: "text-rose-600 font-semibold" };
  if (dl === 0) return { text: "Bugun", cls: "text-amber-600 font-semibold" };
  if (dl === 1) return { text: "Ertaga", cls: "text-amber-600" };
  return { text: `${dl} kun qoldi`, cls: "text-slate-500" };
};

const nextStatus = (s) => {
  const i = STATUSES.indexOf(s);
  return STATUSES[(i + 1) % STATUSES.length];
};

const prevStatus = (s) => {
  const i = STATUSES.indexOf(s);
  return STATUSES[(i - 1 + STATUSES.length) % STATUSES.length];
};

const normalizeTask = (raw) => {
  const t = raw && typeof raw === "object" ? raw : {};
  return {
    id: String(t.id || `t-${Math.random().toString(36).slice(2, 9)}`),
    title: String(t.title || "").trim(),
    districts: normalizeDistricts(t.districts, t.district),
    category: CATEGORIES.includes(t.category) ? t.category : CATEGORIES[0],
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(t.deadline || "")) ? t.deadline : addDays(3),
    priority: PRIORITIES.includes(t.priority) ? t.priority : "O'rta",
    status: STATUSES.includes(t.status) ? t.status : "Yangi",
    nextStep: String(t.nextStep || "").trim(),
    files: Array.isArray(t.files) ? t.files.map(normalizeFile).filter(Boolean) : [],
    createdAt: t.createdAt || new Date().toISOString(),
    updatedAt: t.updatedAt || t.createdAt || new Date().toISOString(),
  };
};

/* BBIT murojaatlari: tuman → admin, topshiriqlardan alohida oqim. */
const normalizeMdo = (raw) => {
  const m = raw && typeof raw === "object" ? raw : {};
  return {
    id: String(m.id || `mdo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    district: DISTRICTS.includes(m.district) ? m.district : DISTRICTS[0],
    type: MDO_TYPES.includes(m.type) ? m.type : MDO_TYPES[0],
    dmt: String(m.dmt || "").trim(),
    person: String(m.person || "").trim(),
    comment: String(m.comment || "").trim(),
    status: MDO_STATUSES.includes(m.status) ? m.status : "Yangi",
    files: Array.isArray(m.files) ? m.files.map(normalizeFile).filter(Boolean) : [],
    createdAt: m.createdAt || new Date().toISOString(),
    updatedAt: m.updatedAt || m.createdAt || new Date().toISOString(),
  };
};

const remoteMdoList = (data) =>
  Array.isArray(data?.mdo) ? data.mdo.map(normalizeMdo).filter((m) => m.dmt || m.person) : [];

const mergeMdoLists = (local = [], remote = []) => {
  const map = new Map(local.map((m) => [m.id, m]));
  remote.forEach((item) => {
    const current = map.get(item.id);
    if (!current) {
      map.set(item.id, item);
      return;
    }
    const incomingNewer = tsValue(item.updatedAt) > tsValue(current.updatedAt);
    const newer = incomingNewer ? item : current;
    const older = incomingNewer ? current : item;
    map.set(item.id, { ...newer, files: mergeFileLists(newer.files, older.files) });
  });
  return [...map.values()];
};

const mdoSignature = (m) =>
  JSON.stringify([
    m.id,
    m.district,
    m.type,
    m.dmt,
    m.person,
    m.comment,
    m.status,
    m.updatedAt,
    (m.files || []).map((f) => `${f.id}:${f.name}`),
  ]);

const sameMdoSet = (a, b) => {
  if (a.length !== b.length) return false;
  const map = new Map(a.map((m) => [m.id, mdoSignature(m)]));
  return b.every((m) => map.get(m.id) === mdoSignature(m));
};

const safeGet = (key) => {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
};

const tsValue = (value) => {
  const stamp = Date.parse(String(value || ""));
  return Number.isNaN(stamp) ? 0 : stamp;
};

/* Har bir topshiriq uchun updatedAt bo'yicha eng yangi nusxa qoladi;
 * teng bo'lsa lokal nusxa ustun, fayl ro'yxatlari esa har doim birlashadi. */
const mergeTaskLists = (local = [], remote = []) => {
  const map = new Map(local.map((t) => [t.id, t]));
  remote.forEach((task) => {
    const current = map.get(task.id);
    if (!current) {
      map.set(task.id, task);
      return;
    }
    const incomingNewer = tsValue(task.updatedAt) > tsValue(current.updatedAt);
    const newer = incomingNewer ? task : current;
    const older = incomingNewer ? current : task;
    map.set(task.id, { ...newer, files: mergeFileLists(newer.files, older.files) });
  });
  return [...map.values()];
};

const remoteTaskList = (data) => {
  const list = Array.isArray(data) ? data : Array.isArray(data?.tasks) ? data.tasks : null;
  if (!list) throw new Error("javobda tasks ro'yxati yo'q");
  return list.map(normalizeTask).filter((t) => t.title);
};

const taskSignature = (t) =>
  JSON.stringify([
    t.id,
    t.title,
    t.districts.join("|"),
    t.category,
    t.deadline,
    t.priority,
    t.status,
    t.nextStep,
    t.updatedAt,
    (t.files || []).map((f) => `${f.id}:${f.name}`),
  ]);

const sameTaskSet = (a, b) => {
  if (a.length !== b.length) return false;
  const map = new Map(a.map((t) => [t.id, taskSignature(t)]));
  return b.every((t) => map.get(t.id) === taskSignature(t));
};

const download = (filename, text, mime = "text/plain;charset=utf-8") => {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

/* ------------------------------------------------------------------ */
/*  Namunaviy ma'lumotlar (8 ta)                                       */
/* ------------------------------------------------------------------ */

const demoTasks = () =>
  [
    {
      title: "ERP tizimida xodimlar ma'lumotlarini yangilash",
      districts: ["Kosonsoy tumani"],
      category: "ERP",
      deadline: addDays(2),
      priority: "Yuqori",
      status: "Jarayonda",
      nextStep: "Tumanlar kesimida ma'lumotlarni yig'ishni yakunlab, markaziy bazaga yuborish",
    },
    {
      title: "eMaktab.uz platformasida o'qituvchilar profillarini tekshirish",
      districts: ["Pop tumani"],
      category: "eMaktab.uz",
      deadline: addDays(0),
      priority: "Yuqori",
      status: "Kutilmoqda",
      nextStep: "Maktab administratoridan xat olish va 12 ta profilni tasdiqlash",
    },
    {
      title: "mdo.uz tizimiga bog'cha ma'lumotlarini kiritish",
      districts: ["Chortoq tumani"],
      category: "mdo.uz",
      deadline: addDays(5),
      priority: "O'rta",
      status: "Yangi",
      nextStep: "Tarbiyalanuvchilar ro'yxatini maktabdan olib, tizimga import qilish",
    },
    {
      title: "Maktab kompyuter texnikasi inventarizatsiyasi",
      districts: ["Uchqo'rg'on tumani"],
      category: "Texnika hisobi",
      deadline: addDays(-3),
      priority: "Yuqori",
      status: "Muddati o'tgan",
      nextStep: "Inventar ro'yxatini yakunlab, viloyat boshqarmasiga hisobot yuborish",
    },
    {
      title: "Kiberxavfsizlik bo'yicha tuman seminari",
      districts: ["Norin tumani"],
      category: "Kiberxavfsizlik",
      deadline: addDays(7),
      priority: "O'rta",
      status: "Jarayonda",
      nextStep: "Ishtirokchilar ro'yxatini tasdiqlash va taqdimotni yakunlash",
    },
    {
      title: "Haftalik hisobotni tayyorlash va yuborish",
      districts: [],
      category: "Hujjat/Hisobot",
      deadline: addDays(0),
      priority: "Yuqori",
      status: "Jarayonda",
      nextStep: "Tumanlar svodkasini jamlab, rahbariyatga imzoga kiritish",
    },
    {
      title: "ERP moduli bo'yicha foydalanuvchilarni o'qitish",
      districts: ["Namangan shahri", "Davlatobod tumani"],
      category: "ERP",
      deadline: addDays(-1),
      priority: "Past",
      status: "Bajarildi",
      nextStep: "O'quv materiallarini tumanlarga tarqatish",
    },
    {
      title: "mdo.uz bo'yicha ochiq murojaatlarni yopish",
      districts: ["Kosonsoy tumani", "Yangiqo'rg'on tumani"],
      category: "mdo.uz",
      deadline: addDays(-2),
      priority: "O'rta",
      status: "Muddati o'tgan",
      nextStep: "3 ta murojaat bo'yicha javob xatini tayyorlash",
    },
  ].map((t, i) => normalizeTask({ ...t, id: `demo-${i + 1}`, createdAt: new Date().toISOString() }));

const loadTasks = () => {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return demoTasks();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return demoTasks();
    return parsed.map(normalizeTask).filter((t) => t.title);
  } catch {
    return demoTasks();
  }
};

const loadMdo = () => {
  try {
    const raw = localStorage.getItem(MDO_STORE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(normalizeMdo).filter((m) => m.dmt || m.person) : [];
  } catch {
    return [];
  }
};

/* ------------------------------------------------------------------ */
/*  Ikonkalar                                                          */
/* ------------------------------------------------------------------ */

const PATHS = {
  plus: <path d="M12 5v14M5 12h14" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.6-3.6" />
    </>
  ),
  download: <path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19h14" />,
  upload: <path d="M12 20V9m0 0 4 4m-4-4-4 4M5 5h14" />,
  sync: (
    <>
      <path d="M20 11a8 8 0 0 0-13.7-5.3L3.5 8.5M4 4v4.5h4.5" />
      <path d="M4 13a8 8 0 0 0 13.7 5.3l2.8-2.8M20 20v-4.5h-4.5" />
    </>
  ),
  clip: <path d="M20 11.5 12.6 19a4.5 4.5 0 0 1-6.4-6.4l7.9-7.9a3 3 0 0 1 4.3 4.3l-7.9 7.9a1.5 1.5 0 0 1-2.2-2.1l7.2-7.2" />,
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  send: <path d="m4 12 16-7-7 16-2.5-6.5L4 12Z" />,
  file: (
    <>
      <path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9l-5.5-5.5Z" />
      <path d="M13.5 3.5V9H19" />
    </>
  ),
  cloud: (
    <path d="M7.5 18.5h9a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.4 9.2 4.7 4.7 0 0 0 7.5 18.5Z" />
  ),
  refresh: <path d="M20 11a8 8 0 1 0-2.4 5.7M20 4.5V11h-6.5" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M15 5.5A1.5 1.5 0 0 0 13.5 4H6a2 2 0 0 0-2 2v7.5A1.5 1.5 0 0 0 5.5 15" />
    </>
  ),
  pencil: <path d="M4 20h4L20 8l-4-4L4 16v4Z" />,
  trash: <path d="M4 7h16M9.5 7V4.8h5V7M6.5 7l1 13h9l1-13" />,
  table: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10" />
    </>
  ),
  board: (
    <>
      <rect x="3.5" y="5" width="5" height="14" rx="1.5" />
      <rect x="10" y="5" width="5" height="9" rx="1.5" />
      <rect x="16.5" y="5" width="4" height="12" rx="1.5" />
    </>
  ),
  up: <path d="m6 14 6-6 6 6" />,
  down: <path d="m6 10 6 6 6-6" />,
  sort: <path d="m8 9 4-4 4 4M8 15l4 4 4-4" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m5 13 4 4L19 7" />,
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M8 3.5V7m8-3.5V7M3.5 10h17" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4.5 21 20H3l9-15.5Z" />
      <path d="M12 10v4.5M12 17.5h.01" />
    </>
  ),
  flag: <path d="M6 21V4h9l-1.5 4L15 12H6" />,
  clipboard: (
    <>
      <rect x="5" y="4.5" width="14" height="16" rx="2" />
      <path d="M9 4.5V3h6v1.5M8.5 10h7M8.5 14h7" />
    </>
  ),
  sparkles: (
    <>
      <path d="M12 3.5l1.8 4.6L18.5 10l-4.7 1.9L12 16.5l-1.8-4.6L5.5 10l4.7-1.9L12 3.5Z" />
      <path d="M18 16.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" />
    </>
  ),
  left: <path d="m14 6-6 6 6 6" />,
  right: <path d="m10 6 6 6-6 6" />,
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  pin: (
    <>
      <path d="M12 21s6-5.2 6-10a6 6 0 1 0-12 0c0 4.8 6 10 6 10Z" />
      <circle cx="12" cy="11" r="2.2" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>
  ),
  unlock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V8a4 4 0 0 1 7.4-2" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8.5" r="3.5" />
      <path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" />
      <path d="M16 5.5a3.5 3.5 0 0 1 0 6.6M18 20c0-2.4-.8-4.2-2-5.2" />
    </>
  ),
};

function Icon({ name, className = "w-4 h-4" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/*  Kichik komponentlar                                                */
/* ------------------------------------------------------------------ */

function StatusBadge({ status, className = "" }) {
  const meta = STATUS_META[status] || STATUS_META.Yangi;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset whitespace-nowrap ${meta.badge} ${className}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
      {status}
    </span>
  );
}

function PriorityChip({ priority }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ring-inset ${PRIORITY_META[priority]}`}
    >
      {priority}
    </span>
  );
}

function CategoryChip({ category }) {
  return (
    <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200 whitespace-nowrap">
      {category}
    </span>
  );
}

const inputCls =
  "min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-sm transition placeholder:text-slate-400 hover:border-slate-300 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100";

const selectCls =
  "min-h-[44px] w-full appearance-none rounded-xl border border-slate-200 bg-white py-2 pl-2.5 pr-7 text-[13px] text-slate-800 shadow-sm transition hover:border-slate-300 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100 sm:pl-3 sm:pr-9 sm:text-sm bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748b%22 stroke-width=%222%22 stroke-linecap=%22round%22><path d=%22m6 9 6 6 6-6%22/></svg>')] bg-[length:14px_14px] bg-[right_0.5rem_center] bg-no-repeat sm:bg-[length:16px_16px] sm:bg-[right_0.65rem_center]";

const btnPrimary =
  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50";

const btnGhost =
  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 active:scale-[.98]";

const btnDanger =
  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-rose-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-700 active:scale-[.98]";

const btnIcon =
  "inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 md:h-8 md:w-8";

/* ------------------------------------------------------------------ */
/*  KPI                                                                */
/* ------------------------------------------------------------------ */

function KpiCard({ label, value, hint, icon, tone, danger, active, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group relative h-full w-full overflow-hidden rounded-2xl border p-3.5 text-left shadow-card transition hover:-translate-y-0.5 hover:shadow-lg sm:p-4 ${
        danger
          ? "border-rose-200 bg-rose-50/80 hover:border-rose-300"
          : "border-slate-200 bg-white hover:border-slate-300"
      } ${active ? "ring-2 ring-indigo-400 ring-offset-1" : ""}`}
    >
      <div className="flex items-start justify-between gap-1.5">
        <p className="min-w-0 flex-1 text-[10.5px] font-semibold uppercase leading-snug tracking-wide text-slate-500 break-words sm:text-[11px]">
          {label}
        </p>
        <span
          className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg sm:h-8 sm:w-8 sm:rounded-xl ${tone}`}
        >
          <Icon name={icon} className="h-4 w-4" />
        </span>
      </div>
      <p
        className={`mt-2 text-xl font-bold leading-tight tabular-nums break-words sm:text-2xl ${
          danger ? "text-rose-600" : "text-slate-900"
        }`}
      >
        {value}
      </p>
      <p
        className={`mt-1 text-[10.5px] leading-snug break-words sm:text-[11px] ${
          danger ? "text-rose-500" : "text-slate-400"
        }`}
      >
        {hint}
      </p>
      <span
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-0.5 ${
          danger ? "bg-rose-400" : "bg-indigo-400"
        } opacity-0 transition group-hover:opacity-100`}
      />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/*  Modal qobig'i                                                      */
/* ------------------------------------------------------------------ */

function Modal({ title, subtitle, icon, onClose, children, footer, width = "max-w-2xl" }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative flex max-h-[92vh] w-full ${width} animate-pop flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl ring-1 ring-slate-900/10 sm:rounded-2xl`}
      >
        <div className="flex items-start gap-3 border-b border-slate-100 px-5 py-4">
          {icon ? (
            <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-600">
              <Icon name={icon} />
            </span>
          ) : null}
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold leading-snug text-slate-900">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p> : null}
          </div>
          <button type="button" onClick={onClose} className={btnIcon} aria-label="Yopish">
            <Icon name="x" />
          </button>
        </div>
        <div className="thin-scroll flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="pb-safe-footer flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-5 pt-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Topshiriq formasi                                                  */
/* ------------------------------------------------------------------ */

function TaskModal({ task, presetStatus, onClose, onSave, lockedDistrict }) {
  const isEdit = Boolean(task);
  const [form, setForm] = useState(() => ({
    title: task?.title || "",
    districts: lockedDistrict
      ? [lockedDistrict]
      : Array.isArray(task?.districts)
        ? [...task.districts]
        : [],
    category: task?.category || CATEGORIES[0],
    deadline: task?.deadline || addDays(3),
    priority: task?.priority || "O'rta",
    status: task?.status || presetStatus || "Yangi",
    nextStep: task?.nextStep || "",
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const picker = useFilePicker();

  const set = (key) => (e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const toggleDistrict = (name) =>
    setForm((f) => ({
      ...f,
      districts: f.districts.includes(name)
        ? f.districts.filter((d) => d !== name)
        : [...f.districts, name],
    }));

  const submit = async (e) => {
    e.preventDefault();
    const next = {};
    if (!form.title.trim()) next.title = "Topshiriq nomini kiriting";
    if (!form.deadline) next.deadline = "Muddatni tanlang";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      await onSave(
        {
          ...form,
          title: form.title.trim(),
          districts: [...form.districts],
          nextStep: form.nextStep.trim(),
        },
        picker.pending
      );
    } finally {
      setSaving(false);
    }
  };

  const Field = ({ id, label, error, children, className = "" }) => (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-slate-600">
        {label} <span className="text-rose-500">*</span>
      </label>
      {children}
      {error ? <p className="mt-1 text-[11px] font-medium text-rose-600">{error}</p> : null}
    </div>
  );

  return (
    <Modal
      title={isEdit ? "Topshiriqni tahrirlash" : "Yangi topshiriq qo'shish"}
      subtitle={
        isEdit
          ? "Mavjud topshiriq ma'lumotlarini yangilang"
          : "Yangi nazorat topshirig'ini ro'yxatga oling"
      }
      icon={isEdit ? "pencil" : "plus"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose}>
            Bekor qilish
          </button>
          <button type="submit" form="task-form" disabled={saving} className={btnPrimary}>
            <Icon name="check" />
            {saving
              ? "Saqlanmoqda…"
              : isEdit
                ? "O'zgarishlarni saqlash"
                : "Topshiriqni saqlash"}
          </button>
        </>
      }
    >
      <form id="task-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="title" className="mb-1 block text-xs font-semibold text-slate-600">
            Topshiriq nomi <span className="text-rose-500">*</span>
          </label>
          <input
            id="title"
            className={inputCls}
            value={form.title}
            onChange={set("title")}
            placeholder="Masalan: ERP tizimida ma'lumotlarni yangilash"
            autoFocus
          />
          {errors.title ? (
            <p className="mt-1 text-[11px] font-medium text-rose-600">{errors.title}</p>
          ) : null}
        </div>

        <div className="sm:col-span-2">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-600">Kimga (tumanlar)</span>
            <span className="text-[11px] font-medium text-slate-400">
              {form.districts.length ? `${form.districts.length} ta tuman` : ALL_DISTRICTS_LABEL}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, districts: [] }))}
              aria-pressed={form.districts.length === 0}
              disabled={Boolean(lockedDistrict)}
              className={`min-h-[44px] rounded-xl border px-3 text-[11.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                form.districts.length === 0
                  ? "border-indigo-600 bg-indigo-600 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:border-indigo-300"
              }`}
            >
              {ALL_DISTRICTS_LABEL}
            </button>
            {DISTRICTS.map((d) => {
              const on = form.districts.includes(d);
              const lockedOut = Boolean(lockedDistrict) && d !== lockedDistrict;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => toggleDistrict(d)}
                  aria-pressed={on}
                  disabled={lockedOut}
                  className={`min-h-[44px] rounded-xl border px-2.5 text-[11.5px] font-medium leading-tight transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    on
                      ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                      : "border-slate-200 bg-white text-slate-600 hover:border-indigo-300"
                  }`}
                >
                  {d}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
            Hech bir tuman belgilanmasa, topshiriq barcha tumanlarga tegishli bo'ladi.
          </p>
        </div>

        <div>
          <label htmlFor="category" className="mb-1 block text-xs font-semibold text-slate-600">
            Yo'nalish
          </label>
          <select id="category" className={selectCls} value={form.category} onChange={set("category")}>
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>

        <Field id="deadline" label="Muddat" error={errors.deadline}>
          <input
            id="deadline"
            type="date"
            className={inputCls}
            value={form.deadline}
            onChange={set("deadline")}
          />
        </Field>

        <div>
          <label htmlFor="priority" className="mb-1 block text-xs font-semibold text-slate-600">
            Muhimlik
          </label>
          <select id="priority" className={selectCls} value={form.priority} onChange={set("priority")}>
            {PRIORITIES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="status" className="mb-1 block text-xs font-semibold text-slate-600">
            Holat
          </label>
          <select id="status" className={selectCls} value={form.status} onChange={set("status")}>
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="nextStep" className="mb-1 block text-xs font-semibold text-slate-600">
            Keyingi qadam
          </label>
          <textarea
            id="nextStep"
            rows={3}
            className={`${inputCls} resize-y`}
            value={form.nextStep}
            onChange={set("nextStep")}
            placeholder="Keyingi qadam yoki izoh (ixtiyoriy)"
          />
        </div>

        <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <p className="text-xs font-semibold text-slate-700">Topshiriq fayllari (Admin → Tuman)</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
            Yo'riqnoma yoki shablon biriktiring — tumanlar ularni topshiriq tafsilotlaridan yuklab oladi.
          </p>
          <FilePicker picker={picker} />
          {isEdit ? (
            <p className="mt-2 text-[11px] text-slate-400">
              Mavjud fayllarni topshiriq tafsilotlari oynasida boshqarish mumkin.
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/*  Tasdiqlash modali                                                  */
/* ------------------------------------------------------------------ */

function ConfirmModal({ title, message, confirmLabel, danger, onClose, onConfirm }) {
  return (
    <Modal
      title={title}
      icon={danger ? "alert" : "refresh"}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose}>
            Bekor qilish
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition active:scale-[.98] ${
              danger ? "bg-rose-600 hover:bg-rose-700" : "bg-indigo-600 hover:bg-indigo-700"
            }`}
          >
            <Icon name={danger ? "trash" : "refresh"} />
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="text-sm leading-relaxed text-slate-600">{message}</p>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/*  Admin PIN-kodi                                                     */
/* ------------------------------------------------------------------ */

function PinField({ id, label, value, onChange, onEnter, autoFocus }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-slate-600">
        {label}
      </label>
      <input
        id={id}
        type="password"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={PIN_MAX}
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onEnter) {
            e.preventDefault();
            onEnter();
          }
        }}
        placeholder="••••"
        className={`${inputCls} text-center font-mono text-lg tracking-[0.35em]`}
      />
    </div>
  );
}

/* PIN-kod faqat shu qurilmada saqlanadi — unutilganda chiqish yo'li ochiq tushuntiriladi. */
function PinHelp() {
  const [open, setOpen] = useState(false);

  return (
    <div className="overflow-hidden rounded-xl border border-amber-200 bg-amber-50/60">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[44px] w-full items-center gap-2 px-3 py-2 text-left"
      >
        <Icon name="alert" className="h-4 w-4 shrink-0 text-amber-600" />
        <span className="flex-1 text-[12px] font-semibold text-amber-800">
          PIN-kodni eslay olmayapsizmi?
        </span>
        <Icon name={open ? "up" : "down"} className="h-4 w-4 shrink-0 text-amber-700" />
      </button>
      {open ? (
        <ol className="list-decimal space-y-1.5 border-t border-amber-200 py-2.5 pl-7 pr-3 text-[11px] leading-relaxed text-amber-900/90">
          <li>
            PIN-kod serverga yuborilmaydi va faqat shu qurilmada saqlanadi. Boshqa qurilmada
            PIN-kod so'ralmaydi — u yerda Admin → “PIN-kodni o'rnatish” orqali yangi PIN qo'ying.
          </li>
          <li>
            Avval <span className="font-semibold">JSON</span> tugmasi bilan zaxira nusxa yuklab
            oling — eksport PIN-kodsiz ishlaydi.
          </li>
          <li>
            “PIN-kodni tiklash” tugmasi PIN-kodni shu qurilmadan o'chiradi. Topshiriqlar, BBIT
            murojaatlari va fayllar saqlanib qoladi, eski PIN hech qayerda tiklanmaydi.
          </li>
          <li>
            Tiklashdan so'ng “PIN-kodni o'rnatish” bilan yangi 4–6 raqamli PIN-kod qo'ying.
          </li>
        </ol>
      ) : null}
    </div>
  );
}

function CloudAccountPanel({ session, profile, state, districts, onSignIn, onSignOut, onRefresh }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const busyTone =
    state?.status === "error"
      ? "text-rose-600"
      : state?.status === "ready"
        ? "text-emerald-600"
        : "text-slate-500";

  if (session?.user) {
    const roleLabel =
      profile?.role === "super_admin"
        ? "Viloyat administratori — barcha tumanlar"
        : profile?.role === "district_admin"
          ? "Tuman administratori"
          : "Rol belgilanmagan";
    const districtName = profile?.districtId
      ? districts?.find((d) => d.id === profile.districtId)?.name || ""
      : "";

    return (
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white text-indigo-600 ring-1 ring-indigo-200">
            <Icon name="cloud" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-800">
              {profile?.fullName || session.user.email}
            </p>
            <p className="text-[11px] leading-snug text-slate-500">
              {session.user.email} · {roleLabel}
              {districtName ? ` · ${districtName}` : ""}
            </p>
            {profile?.missing ? (
              <p className="mt-1 text-[11px] leading-snug text-amber-700">
                `profiles` jadvalida bu foydalanuvchi uchun yozuv yo'q — rol berilmaguncha faqat
                lokal ko'rinish ishlaydi.
              </p>
            ) : null}
            {state?.message ? (
              <p className={`mt-1 text-[11px] leading-snug ${busyTone}`}>{state.message}</p>
            ) : null}
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button type="button" className={`${btnGhost} min-h-[38px] px-3 py-1.5 text-[12px]`} onClick={onRefresh}>
            <Icon name="refresh" className="h-4 w-4" />
            Bulutdan yangilash
          </button>
          <button
            type="button"
            className={`${btnGhost} min-h-[38px] px-3 py-1.5 text-[12px]`}
            onClick={async () => {
              setError("");
              setBusy(true);
              try {
                await onSignOut();
              } catch (e) {
                setError(String(e?.message || e));
              } finally {
                setBusy(false);
              }
            }}
            disabled={busy}
          >
            <Icon name="x" className="h-4 w-4" />
            Chiqish
          </button>
        </div>
        {error ? <p className="mt-1 text-[11px] font-medium text-rose-600">{error}</p> : null}
      </div>
    );
  }

  return (
    <form
      className="rounded-xl border border-slate-200 bg-slate-50 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        if (!email.trim() || !password) {
          setError("Email va parolni kiriting");
          return;
        }
        setBusy(true);
        try {
          const result = await onSignIn(email, password);
          if (!result?.ok) setError(result?.message || "Kirishda xatolik");
          else setPassword("");
        } catch (err) {
          setError(String(err?.message || err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-800">
        <Icon name="cloud" className="h-4 w-4 text-indigo-600" />
        Supabase hisobi
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
        Topshiriqlar markaziy bazada saqlanishi uchun email va parol bilan kiring. Kirmasangiz
        ilova avvalgidek shu qurilmadagi nusxa bilan ishlaydi.
      </p>
      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
        <input
          type="email"
          inputMode="email"
          autoComplete="username"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError("");
          }}
          placeholder="email@example.com"
          aria-label="Email"
          className={inputCls}
        />
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError("");
          }}
          placeholder="Parol"
          aria-label="Parol"
          className={inputCls}
        />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button type="submit" className={`${btnPrimary} min-h-[38px] px-3 py-1.5 text-[12px]`} disabled={busy}>
          <Icon name="unlock" className="h-4 w-4" />
          {busy ? "Kirilmoqda…" : "Kirish"}
        </button>
        {state?.message ? (
          <span className={`min-w-0 flex-1 text-[11px] leading-snug ${busyTone}`}>{state.message}</span>
        ) : null}
      </div>
      {error ? <p className="mt-1 text-[11px] font-medium text-rose-600">{error}</p> : null}
    </form>
  );
}

function AdminModal({ pin, unlocked, onClose, onSetPin, onUnlock, onLock, onReset, cloud }) {
  const cloudPanel = cloud ? <CloudAccountPanel {...cloud} /> : null;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [changing, setChanging] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetWord, setResetWord] = useState("");
  const [error, setError] = useState("");

  const startReset = () => {
    setResetting(true);
    setChanging(false);
    setCurrent("");
    setNext("");
    setRepeat("");
    setResetWord("");
    setError("");
  };

  const cancelReset = () => {
    setResetting(false);
    setResetWord("");
    setError("");
  };

  const confirmReset = () => {
    if (!unlocked && resetWord.trim().toUpperCase() !== "TIKLASH") {
      setError("Tasdiqlash uchun TIKLASH so'zini yozing");
      return;
    }
    setResetting(false);
    setResetWord("");
    setError("");
    onReset();
  };

  const submitSetup = () => {
    if (!PIN_PATTERN.test(next)) return setError("PIN-kod 4–6 raqamdan iborat bo'lishi kerak");
    if (next !== repeat) return setError("PIN-kodlar mos kelmadi");
    onSetPin(next);
    onClose();
  };

  const submitUnlock = () => {
    if (current !== pin) {
      setError("PIN-kod noto'g'ri");
      setCurrent("");
      return;
    }
    onUnlock();
  };

  const submitChange = () => {
    if (current !== pin) {
      setError("PIN-kod noto'g'ri");
      setCurrent("");
      return;
    }
    if (!PIN_PATTERN.test(next)) return setError("Yangi PIN-kod 4–6 raqamdan iborat bo'lishi kerak");
    if (next !== repeat) return setError("Yangi PIN-kodlar mos kelmadi");
    onSetPin(next);
    onClose();
  };

  const errorText = error ? (
    <p role="alert" className="text-[11px] font-medium text-rose-600">
      {error}
    </p>
  ) : null;

  return (
    <Modal
      title="Admin PIN-kodi"
      subtitle="Administrator amallarini himoyalash"
      icon={unlocked ? "unlock" : "lock"}
      onClose={onClose}
      width="max-w-md"
      footer={
        resetting ? (
          <>
            <button type="button" className={btnGhost} onClick={cancelReset}>
              Bekor qilish
            </button>
            <button type="button" className={btnDanger} onClick={confirmReset}>
              <Icon name="trash" />
              PIN-kodni o'chirish
            </button>
          </>
        ) : !pin ? (
          <>
            <button type="button" className={btnGhost} onClick={onClose}>
              Bekor qilish
            </button>
            <button type="button" className={btnPrimary} onClick={submitSetup}>
              <Icon name="check" />
              PIN-kodni saqlash
            </button>
          </>
        ) : !unlocked ? (
          <>
            <button type="button" className={btnGhost} onClick={onClose}>
              Bekor qilish
            </button>
            <button type="button" className={btnPrimary} onClick={submitUnlock}>
              <Icon name="unlock" />
              Ochish
            </button>
          </>
        ) : changing ? (
          <>
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                setChanging(false);
                setCurrent("");
                setNext("");
                setRepeat("");
                setError("");
              }}
            >
              Bekor qilish
            </button>
            <button type="button" className={btnPrimary} onClick={submitChange}>
              <Icon name="check" />
              Saqlash
            </button>
          </>
        ) : (
          <>
            <button type="button" className={btnGhost} onClick={onClose}>
              Yopish
            </button>
            <button type="button" className={btnGhost} onClick={onLock}>
              <Icon name="lock" />
              Qulflash
            </button>
            <button
              type="button"
              className={btnPrimary}
              onClick={() => {
                setChanging(true);
                setError("");
              }}
            >
              PIN-kodni o'zgartirish
            </button>
          </>
        )
      }
    >
      <div className="space-y-3">
        {cloudPanel}
        {resetting ? (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-rose-700">
                <Icon name="alert" className="h-4 w-4" />
                PIN-kod o'chiriladi
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-rose-700/90">
                Topshiriqlar, BBIT murojaatlari va fayllar o'chmaydi. Yangi PIN-kod o'rnatilgunga
                qadar admin amallari PIN-kodsiz bajariladi.
              </p>
            </div>
            {unlocked ? (
              <p className="text-[12px] leading-relaxed text-slate-600">
                Admin rejimi ochiq, shuning uchun PIN-kodni tasdiqlash so'ralmaydi. O'chirgandan
                so'ng darhol yangi PIN-kod o'rnatishingiz mumkin.
              </p>
            ) : (
              <>
                <p className="text-[12px] leading-relaxed text-slate-600">
                  PIN-kodni eslay olmasangiz, uni shu qurilmada o'chirib, yangisini o'rnatish
                  mumkin. Tasdiqlash uchun quyiga{" "}
                  <span className="font-mono font-semibold text-slate-800">TIKLASH</span> so'zini
                  yozing.
                </p>
                <input
                  id="admin-pin-reset-word"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={resetWord}
                  autoFocus
                  onChange={(e) => {
                    setResetWord(e.target.value);
                    setError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      confirmReset();
                    }
                  }}
                  placeholder="TIKLASH"
                  className={`${inputCls} text-center font-mono text-base tracking-[0.2em]`}
                />
                {errorText}
              </>
            )}
          </div>
        ) : (
        <>
        <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[12px] leading-relaxed text-slate-600">
          Admin amallari — topshiriq qo'shish, tahrirlash, o'chirish va BBIT murojaati holatini
          o'zgartirish — PIN-kod bilan himoyalanadi. Tuman foydalanuvchilari javob fayllari va BBIT
          murojaatlarini PIN-kodsiz yuboraveradi.
        </p>

        {!pin ? (
          <div className="space-y-2.5">
            <p className="text-[12px] leading-relaxed text-slate-500">
              PIN-kod hali o'rnatilmagan, shuning uchun admin amallari himoyasiz. 4–6 raqamdan iborat
              PIN-kod o'rnating.
            </p>
            <PinField
              id="admin-pin-new"
              label="Yangi PIN-kod (4–6 raqam)"
              value={next}
              onChange={(v) => {
                setNext(v);
                setError("");
              }}
              autoFocus
            />
            <PinField
              id="admin-pin-repeat"
              label="PIN-kodni tasdiqlang"
              value={repeat}
              onChange={(v) => {
                setRepeat(v);
                setError("");
              }}
              onEnter={submitSetup}
            />
            {errorText}
            <p className="text-[11px] text-slate-400">
              PIN-kod faqat shu qurilmada (localStorage) saqlanadi va serverga yuborilmaydi.
            </p>
          </div>
        ) : !unlocked ? (
          <div className="space-y-2.5">
            <p className="text-[12px] leading-relaxed text-slate-500">
              Admin amallarini bajarish uchun PIN-kodni kiriting.
            </p>
            <PinField
              id="admin-pin-unlock"
              label="PIN-kod"
              value={current}
              onChange={(v) => {
                setCurrent(v);
                setError("");
              }}
              onEnter={submitUnlock}
              autoFocus
            />
            {errorText}
            <PinHelp />
            <button
              type="button"
              onClick={startReset}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-white px-3 py-2 text-[12px] font-semibold text-rose-600 transition hover:border-rose-300 hover:bg-rose-50 active:scale-[.98]"
            >
              <Icon name="refresh" className="h-4 w-4" />
              PIN-kodni tiklash
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-emerald-700">
                <Icon name="unlock" className="h-4 w-4" />
                Admin rejimi ochiq
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-emerald-700/80">
                15 daqiqa harakatsizlikdan so'ng qulf avtomatik yopiladi. “Qulflash” bilan darhol
                yopishingiz mumkin.
              </p>
            </div>
            {changing ? (
              <div className="space-y-2.5">
                <PinField
                  id="admin-pin-current"
                  label="Joriy PIN-kod"
                  value={current}
                  onChange={(v) => {
                    setCurrent(v);
                    setError("");
                  }}
                  autoFocus
                />
                <PinField
                  id="admin-pin-change"
                  label="Yangi PIN-kod (4–6 raqam)"
                  value={next}
                  onChange={(v) => {
                    setNext(v);
                    setError("");
                  }}
                />
                <PinField
                  id="admin-pin-change-repeat"
                  label="Yangi PIN-kodni tasdiqlang"
                  value={repeat}
                  onChange={(v) => {
                    setRepeat(v);
                    setError("");
                  }}
                  onEnter={submitChange}
                />
                {errorText}
              </div>
            ) : (
              <div className="space-y-2.5">
                <p className="text-[11px] leading-relaxed text-slate-500">
                  PIN-kodni o'zgartirish uchun “PIN-kodni o'zgartirish” tugmasini bosing.
                </p>
                <PinHelp />
                <button
                  type="button"
                  onClick={startReset}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-white px-3 py-2 text-[12px] font-semibold text-rose-600 transition hover:border-rose-300 hover:bg-rose-50 active:scale-[.98]"
                >
                  <Icon name="refresh" className="h-4 w-4" />
                  PIN-kodni o'chirish yoki tiklash
                </button>
                <p className="text-[11px] leading-relaxed text-slate-400">
                  PIN-kodni unutgan bo'lsangiz ham shu tugma orqali uni o'chirib, yangisini
                  o'rnatishingiz mumkin — topshiriqlar va BBIT murojaatlari saqlanadi.
                </p>
              </div>
            )}
          </div>
        )}
        </>
        )}
      </div>
    </Modal>
  );
}

function PinPromptModal({ reason, pin, onClose, onConfirm }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");

  const submit = () => {
    if (value !== pin) {
      setError("PIN-kod noto'g'ri");
      setValue("");
      return;
    }
    onConfirm();
  };

  return (
    <Modal
      title="Admin PIN-kodi"
      subtitle={reason}
      icon="lock"
      onClose={onClose}
      width="max-w-sm"
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose}>
            Bekor qilish
          </button>
          <button type="button" className={btnPrimary} onClick={submit}>
            <Icon name="check" />
            Tasdiqlash
          </button>
        </>
      }
    >
      <div className="space-y-2.5">
        <p className="text-[12px] leading-relaxed text-slate-500">
          Bu amal administrator uchun. Davom etish uchun 4–6 raqamli PIN-kodni kiriting.
        </p>
        <PinField
          id="admin-pin-prompt"
          label="PIN-kod"
          value={value}
          onChange={(v) => {
            setValue(v);
            setError("");
          }}
          onEnter={submit}
          autoFocus
        />
        {error ? (
          <p role="alert" className="text-[11px] font-medium text-rose-600">
            {error}
          </p>
        ) : null}
        <PinHelp />
        <p className="text-[11px] leading-relaxed text-slate-400">
          PIN-kodni eslay olmasangiz, bu oynani yopib “Admin” tugmasini bosing va u yerda
          “PIN-kodni tiklash”ni tanlang.
        </p>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/*  Jadval ko'rinishi                                                  */
/* ------------------------------------------------------------------ */

const COLUMNS = [
  { key: "title", label: "Topshiriq nomi", className: "min-w-[240px]" },
  { key: "district", label: "Tumanlar", className: "min-w-[200px]" },
  { key: "category", label: "Yo'nalish", className: "min-w-[130px]" },
  { key: "deadline", label: "Muddat", className: "min-w-[125px]" },
  { key: "status", label: "Holat", className: "min-w-[135px]" },
  { key: "nextStep", label: "Keyingi qadam", className: "min-w-[220px]" },
];

function TableView({ tasks, sort, onSort, onEdit, onDelete, onAdvance, onAdd, onOpen }) {
  return (
    <div className="-mx-4 overflow-hidden border-y border-slate-200 bg-white shadow-card sm:mx-0 sm:rounded-2xl sm:border">
      <div className="flex items-center gap-1.5 border-b border-slate-100 bg-slate-50/60 px-4 py-2 text-[11px] font-medium text-slate-500 sm:hidden">
        <Icon name="sort" className="h-3.5 w-3.5 -rotate-90 text-slate-400" />
        Jadvalni chapga va o'ngga surib ko'ring
      </div>
      <div className="thin-scroll overflow-x-auto">
        <table className="w-full min-w-[980px] border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80">
              {COLUMNS.map((col) => {
                const active = sort.key === col.key;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={`px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wide ${col.className}`}
                  >
                    <button
                      type="button"
                      onClick={() => onSort(col.key)}
                      className={`inline-flex min-h-[44px] items-center gap-1 transition sm:min-h-0 ${
                        active ? "text-indigo-600" : "text-slate-500 hover:text-slate-800"
                      }`}
                      aria-label={`${col.label} bo'yicha saralash`}
                    >
                      {col.label}
                      <Icon
                        name={active ? (sort.dir === "asc" ? "up" : "down") : "sort"}
                        className={`h-3.5 w-3.5 ${active ? "opacity-100" : "opacity-40"}`}
                      />
                    </button>
                  </th>
                );
              })}
              <th
                scope="col"
                className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-slate-500"
              >
                Amallar
              </th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => {
              const dl = deadlineInfo(t);
              return (
                <tr
                  key={t.id}
                  className="group border-b border-slate-100 align-top transition last:border-0 hover:bg-indigo-50/30"
                >
                  <td className="px-3 py-3">
                    <div className="flex items-start gap-2">
                      <span
                        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                          (STATUS_META[t.status] || STATUS_META.Yangi).dot
                        }`}
                      />
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => onOpen(t)}
                          className="text-left text-sm font-semibold leading-snug text-slate-800 hover:text-indigo-700 hover:underline"
                          title="Fayllar va javoblarni ko'rish"
                        >
                          {t.title}
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <PriorityChip priority={t.priority} />
                          {t.files?.length ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                              <Icon name="clip" className="h-3 w-3" />
                              {t.files.length}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <p className="line-clamp-2 max-w-[230px] text-[12px] font-medium leading-snug text-slate-700">
                      {districtsLabel(t)}
                    </p>
                  </td>
                  <td className="px-3 py-3">
                    <CategoryChip category={t.category} />
                  </td>
                  <td className="px-3 py-3">
                    <p className="text-sm font-medium tabular-nums text-slate-700">{fmtDate(t.deadline)}</p>
                    <p className={`mt-0.5 text-[11px] ${dl.cls}`}>{dl.text}</p>
                  </td>
                  <td className="px-3 py-3">
                    <StatusBadge status={t.status} />
                  </td>
                  <td className="px-3 py-3">
                    <p className="line-clamp-2 max-w-[260px] text-[12px] leading-snug text-slate-500">
                      {t.nextStep || "—"}
                    </p>
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex items-center justify-end gap-1 opacity-70 transition group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => onAdvance(t)}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition hover:border-indigo-300 hover:text-indigo-700 md:min-h-0 md:h-8"
                        title="Holatni keyingisiga o'zgartirish"
                      >
                        <Icon name="refresh" className="h-3.5 w-3.5" />
                        Holat
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpen(t)}
                        className={btnIcon}
                        title="Fayllar va javoblar"
                        aria-label="Fayllar va javoblar"
                      >
                        <Icon name="clip" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onEdit(t)}
                        className={btnIcon}
                        title="Tahrirlash"
                        aria-label="Tahrirlash"
                      >
                        <Icon name="pencil" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(t)}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 md:h-8 md:w-8"
                        title="O'chirish"
                        aria-label="O'chirish"
                      >
                        <Icon name="trash" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {tasks.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
          <span className="grid h-11 w-11 place-items-center rounded-2xl bg-slate-100 text-slate-400">
            <Icon name="search" className="h-5 w-5" />
          </span>
          <p className="text-sm font-semibold text-slate-700">Topshiriq topilmadi</p>
          <p className="max-w-sm text-xs text-slate-500">
            Filtrlarni o'zgartiring yoki yangi topshiriq qo'shing.
          </p>
          <button type="button" onClick={onAdd} className={`${btnPrimary} mt-2`}>
            <Icon name="plus" />
            Yangi topshiriq qo'shish
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Doska (Kanban)                                                     */
/* ------------------------------------------------------------------ */

function KanbanCard({ task, onEdit, onDelete, onMove, onOpen, onDragStart, onDragEnd }) {
  const dl = deadlineInfo(task);
  return (
    <article
      draggable
      onDragStart={(e) => onDragStart(e, task)}
      onDragEnd={onDragEnd}
      className="grab animate-pop rounded-xl border border-slate-200 bg-white p-3 shadow-sm transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md"
    >
      <div className="flex items-start justify-between gap-2">
        <CategoryChip category={task.category} />
        <PriorityChip priority={task.priority} />
      </div>

      <button
        type="button"
        onClick={() => onOpen(task)}
        className="mt-2 block w-full text-left text-[13px] font-semibold leading-snug text-slate-800 hover:text-indigo-700 hover:underline"
        title="Fayllar va javoblarni ko'rish"
      >
        {task.title}
      </button>

      <div className="mt-2 space-y-1">
        <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <Icon name="pin" className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="truncate">{districtsLabel(task)}</span>
        </p>
        <p className="flex items-center gap-1.5 text-[11px]">
          <Icon name="calendar" className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="tabular-nums text-slate-600">{fmtDate(task.deadline)}</span>
          <span className={dl.cls}>· {dl.text}</span>
        </p>
      </div>

      {task.nextStep ? (
        <p className="mt-2 line-clamp-2 rounded-lg bg-slate-50 px-2 py-1.5 text-[11px] leading-snug text-slate-500">
          <span className="font-semibold text-slate-600">Keyingi: </span>
          {task.nextStep}
        </p>
      ) : null}

      <div className="mt-2.5 flex items-center justify-end border-t border-slate-100 pt-2">
        <div className="flex shrink-0 items-center justify-end">
          <button
            type="button"
            onClick={() => onMove(task, prevStatus(task.status))}
            className={btnIcon}
            title="Oldingi bosqichga o'tkazish"
            aria-label="Oldingi bosqichga o'tkazish"
          >
            <Icon name="left" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onOpen(task)}
            className={`${btnIcon} relative`}
            title="Fayllar va javoblar"
            aria-label="Fayllar va javoblar"
          >
            <Icon name="clip" className="h-3.5 w-3.5" />
            {task.files?.length ? (
              <span className="absolute right-0 top-0 grid h-4 min-w-4 place-items-center rounded-full bg-indigo-600 px-1 text-[9px] font-bold text-white">
                {task.files.length}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => onEdit(task)}
            className={btnIcon}
            title="Tahrirlash"
            aria-label="Tahrirlash"
          >
            <Icon name="pencil" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(task)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 md:h-8 md:w-8"
            title="O'chirish"
            aria-label="O'chirish"
          >
            <Icon name="trash" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onMove(task, nextStatus(task.status))}
            className={btnIcon}
            title="Keyingi bosqichga o'tkazish"
            aria-label="Keyingi bosqichga o'tkazish"
          >
            <Icon name="right" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </article>
  );
}

function KanbanView({ tasks, onEdit, onDelete, onMove, onAdd, onOpen }) {
  const [dragging, setDragging] = useState(null);
  const [over, setOver] = useState(null);

  const onDragStart = (e, task) => {
    setDragging(task.id);
    e.dataTransfer.setData("text/plain", task.id);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDrop = (e, status) => {
    e.preventDefault();
    const id = e.dataTransfer.getData("text/plain") || dragging;
    const task = tasks.find((t) => t.id === id);
    setOver(null);
    setDragging(null);
    if (task && task.status !== status) onMove(task, status);
  };

  return (
    <div className="thin-scroll -mx-4 snap-x snap-mandatory overflow-x-auto px-4 pb-2 sm:-mx-1 sm:px-1">
      <div className="flex min-w-max gap-3">
        {STATUSES.map((status) => {
          const meta = STATUS_META[status];
          const items = tasks.filter((t) => t.status === status);
          const isOver = over === status;
          return (
            <section
              key={status}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(status);
              }}
              onDragLeave={() => setOver((s) => (s === status ? null : s))}
              onDrop={(e) => handleDrop(e, status)}
              className={`flex w-[272px] shrink-0 snap-start flex-col rounded-2xl border bg-slate-100/60 transition sm:w-[290px] ${
                isOver ? "border-indigo-400 bg-indigo-50/70 ring-2 ring-indigo-200" : "border-slate-200"
              }`}
            >
              <header className="flex items-center justify-between gap-2 border-b border-slate-200/80 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${meta.dot}`} />
                  <h3 className="text-[12px] font-semibold text-slate-700">{status}</h3>
                  <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-slate-500 ring-1 ring-slate-200">
                    {items.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onAdd(status)}
                  className={btnIcon}
                  title={`${status} holatida qo'shish`}
                  aria-label={`${status} holatida topshiriq qo'shish`}
                >
                  <Icon name="plus" className="h-3.5 w-3.5" />
                </button>
              </header>

              <div className="board-col thin-scroll flex max-h-[560px] flex-1 flex-col gap-2 overflow-y-auto p-2.5">
                {items.map((t) => (
                  <KanbanCard
                    key={t.id}
                    task={t}
                    onEdit={onEdit}
                    onDelete={onDelete}
                    onMove={onMove}
                    onOpen={onOpen}
                    onDragStart={onDragStart}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  />
                ))}
                {items.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-slate-300 px-3 py-8 text-center text-[11px] text-slate-400">
                    Topshiriq yo'q — kartani shu yerga tortib tashlang
                  </div>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Svodka                                                             */
/* ------------------------------------------------------------------ */

function buildSvodka(list, filtersActive) {
  const total = list.length;
  const done = list.filter((t) => t.status === "Bajarildi");
  const progress = list.filter((t) => t.status === "Jarayonda");
  const waiting = list.filter((t) => t.status === "Kutilmoqda");
  const fresh = list.filter((t) => t.status === "Yangi");
  const overdue = list.filter(isOverdue);
  const todayList = list.filter(isDueToday);
  const active = list.filter((t) => t.status !== "Bajarildi");
  const pct = total ? Math.round((done.length / total) * 100) : 0;

  const lines = [];
  lines.push("MINTAQAVIY NAZORAT SVODKASI");
  lines.push(`Sana: ${fmtDate(todayKey())} | IT va raqamlashtirish bo'limi`);
  if (filtersActive) lines.push(`Ko'lam: joriy filtr bo'yicha ${total} ta topshiriq`);
  lines.push("");
  lines.push("1. UMUMIY KO'RSATKICHLAR");
  lines.push(`   - Jami topshiriqlar: ${total} ta`);
  lines.push(`   - Bajarildi: ${done.length} ta (${pct}%)`);
  lines.push(`   - Jarayonda: ${progress.length} ta`);
  lines.push(`   - Kutilmoqda: ${waiting.length} ta`);
  lines.push(`   - Yangi: ${fresh.length} ta`);
  lines.push(`   - Bugun muddati tugaydi: ${todayList.length} ta`);
  lines.push(`   - Muddati o'tgan: ${overdue.length} ta`);
  lines.push("");

  lines.push("2. TUMANLAR KESIMIDA HOLAT");
  const allScope = list.filter((t) => !t.districts?.length);
  const districtRows = DISTRICTS.map((d) => ({
    district: d,
    items: list.filter((t) => t.districts?.includes(d)),
  })).filter((r) => r.items.length);
  if (!allScope.length && !districtRows.length) lines.push("   - Ma'lumot yo'q.");
  const summarize = (items) => {
    const od = items.filter(isOverdue).length;
    const dn = items.filter((t) => t.status === "Bajarildi").length;
    return `${items.length} ta (bajarildi ${dn}, kechikkan ${od})`;
  };
  if (allScope.length) lines.push(`   - ${ALL_DISTRICTS_LABEL} (umumiy): ${summarize(allScope)}`);
  districtRows.forEach(({ district, items }) => {
    lines.push(`   - ${district}: ${summarize(items)}`);
  });
  lines.push("");

  lines.push("3. MUDDATI O'TGAN TOPSHIRIQLAR");
  if (!overdue.length) {
    lines.push("   - Muddati o'tgan topshiriqlar mavjud emas.");
  } else {
    const grouped = {};
    overdue.forEach((t) => {
      const key = districtsLabel(t);
      grouped[key] = grouped[key] || [];
      grouped[key].push(t);
    });
    Object.keys(grouped).forEach((scope) => {
      lines.push(`   ${scope} — ${grouped[scope].length} ta:`);
      grouped[scope].forEach((t) => {
        const late = Math.abs(daysLeft(t.deadline));
        lines.push(
          `     * ${t.title} | ${districtsLabel(t)} | muddat: ${fmtDate(t.deadline)} (${late} kun kechikdi)`
        );
      });
    });
  }
  lines.push("");

  lines.push("4. YAQIN MUDDATLI VA SHOSHILINCH CHORALAR");
  const urgent = [...active]
    .sort(
      (a, b) =>
        Number(isOverdue(b)) - Number(isOverdue(a)) ||
        String(a.deadline).localeCompare(String(b.deadline))
    )
    .slice(0, 6);
  if (!urgent.length) lines.push("   - Faol topshiriqlar yo'q.");
  urgent.forEach((t, i) => {
    const dl = daysLeft(t.deadline);
    const when = dl < 0 ? `${Math.abs(dl)} kun kechikdi` : dl === 0 ? "bugun" : `${dl} kun qoldi`;
    lines.push(
      `   ${i + 1}. ${t.title} — ${districtsLabel(t)}. Muddat: ${fmtDate(t.deadline)} (${when}).`
    );
    if (t.nextStep) lines.push(`      Keyingi qadam: ${t.nextStep}`);
  });
  lines.push("");

  lines.push("5. XULOSA");
  if (!total) {
    lines.push("   - Tanlangan filtr bo'yicha topshiriqlar mavjud emas.");
  } else if (overdue.length) {
    const worst = Object.entries(
      overdue
        .flatMap((t) => (t.districts?.length ? t.districts : [ALL_DISTRICTS_LABEL]))
        .reduce((acc, name) => {
          acc[name] = (acc[name] || 0) + 1;
          return acc;
        }, {})
    ).sort((a, b) => b[1] - a[1])[0];
    lines.push(
      `   - ${overdue.length} ta topshiriq muddatidan oshgan. Birinchi navbatda ${worst[0]} tumani bo'yicha chora ko'rish zarur.`
    );
    lines.push(`   - Umumiy bajarilish darajasi: ${pct}%. Bugun ${todayList.length} ta topshiriq muddati tugaydi.`);
  } else if (todayList.length) {
    lines.push(
      `   - Muddati o'tgan topshiriq yo'q. Bugun ${todayList.length} ta topshiriqning muddati tugaydi — nazoratni kuchaytirish tavsiya etiladi.`
    );
    lines.push(`   - Umumiy bajarilish darajasi: ${pct}%.`);
  } else {
    lines.push(`   - Barcha topshiriqlar muddatida. Umumiy bajarilish darajasi: ${pct}%.`);
  }
  lines.push("");
  lines.push("Svodka joriy ma'lumotlar asosida avtomatik shakllantirildi.");
  return lines.join("\n");
}

function SvodkaModal({ tasks, allTasks, filtersActive, onClose, onCopy, copied }) {
  const text = useMemo(() => buildSvodka(tasks, filtersActive), [tasks, filtersActive]);
  const lines = text.split("\n").length;

  return (
    <Modal
      title="Svodka olish"
      subtitle="Rahbariyatga yuborish uchun tayyor matn (Telegram / Word)"
      icon="sparkles"
      onClose={onClose}
      width="max-w-3xl"
      footer={
        <>
          <span className="mr-auto hidden text-[11px] text-slate-400 sm:block">
            Filtrga mos {tasks.length} ta / jami {allTasks.length} ta topshiriq · {lines} qator
          </span>
          <button type="button" className={btnGhost} onClick={onClose}>
            Yopish
          </button>
          <button
            type="button"
            onClick={() => onCopy(text)}
            className={copied ? `${btnPrimary} !bg-emerald-600 hover:!bg-emerald-700` : btnPrimary}
          >
            <Icon name={copied ? "check" : "copy"} />
            {copied ? "Nusxalandi" : "Matnni nusxalash"}
          </button>
        </>
      }
    >
      <pre className="thin-scroll max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-4 font-mono text-[12px] leading-relaxed text-slate-700">
        {text}
      </pre>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/*  Sinxronlash modali                                                 */
/* ------------------------------------------------------------------ */

const APPS_SCRIPT_SNIPPET = `const NAME = 'nazorat-crm-data.json';

function file_() {
  const files = DriveApp.getFilesByName(NAME);
  return files.hasNext()
    ? files.next()
    : DriveApp.createFile(NAME, '[]', MimeType.PLAIN_TEXT);
}

function out_(text) {
  return ContentService.createTextOutput(text)
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return out_(file_().getBlob().getDataAsString());
}

function doPost(e) {
  const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  if (Array.isArray(body)) {
    file_().setContent(JSON.stringify(body));
  } else {
    file_().setContent(JSON.stringify({
      tasks: body.tasks || [],
      mdo: body.mdo || []
    }));
  }
  return out_(JSON.stringify({ ok: true }));
}`;

function SyncModal({
  tasks,
  mdo = [],
  onClose,
  onExport,
  onImportFile,
  syncUrl,
  autoSync,
  state,
  onSaveUrl,
  onPush,
  onPull,
  onToggleAuto,
  storage,
  onSaveStorage,
}) {
  const [draft, setDraft] = useState(syncUrl);
  const [urlError, setUrlError] = useState("");
  const [storageDraft, setStorageDraft] = useState({
    url: storage?.url || "",
    key: storage?.key || "",
    bucket: storage?.bucket || "",
  });
  const [storageError, setStorageError] = useState("");
  const fileRef = useRef(null);

  const applyUrl = () => {
    const value = draft.trim();
    if (value && !/^https?:\/\/[^\s]+$/i.test(value)) {
      setUrlError("To'liq havola kiriting: https://script.google.com/macros/s/.../exec");
      return;
    }
    setUrlError("");
    onSaveUrl(value);
  };

  const applyStorage = () => {
    const cfg = {
      url: storageDraft.url.trim().replace(/\/+$/, ""),
      key: storageDraft.key.trim(),
      bucket: storageDraft.bucket.trim(),
    };
    const filled = [cfg.url, cfg.key, cfg.bucket].filter(Boolean).length;
    if (filled && filled < 3) {
      setStorageError("URL, kalit va bucket — uchalasi ham to'ldirilishi kerak.");
      return;
    }
    if (cfg.url && !/^https?:\/\/[^\s]+$/i.test(cfg.url)) {
      setStorageError("To'liq https://... loyiha URL manzilini kiriting.");
      return;
    }
    setStorageError("");
    onSaveStorage(cfg);
  };

  const toneCls =
    state.tone === "err"
      ? "text-rose-600"
      : state.tone === "ok"
        ? "text-emerald-600"
        : "text-slate-500";

  return (
    <Modal
      title="Ma'lumotlarni ko'chirish / Sinxronlash"
      subtitle="Telefon va kompyuter o'rtasida topshiriqlarni ko'chirish"
      icon="sync"
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <span className="mr-auto hidden text-[11px] text-slate-400 sm:block">
            {tasks.length} ta topshiriq · {mdo.length} ta BBIT murojaati · localStorage zaxirasi
          </span>
          <button type="button" className={btnGhost} onClick={onClose}>
            Yopish
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <section className="rounded-2xl border border-slate-200 p-3.5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <Icon name="download" className="h-4 w-4 text-indigo-600" />
            1. Fayl orqali ko'chirish (zaxira)
          </h3>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
            Barcha topshiriqlar va BBIT murojaatlarini bitta JSON faylga saqlang va boshqa qurilmada
            import qiling. Bu usul internet talab qilmaydi. Import updatedAt bo'yicha birlashtiradi —
            qurilmadagi yangiroq yozuv zaxira fayldagi eski nusxa bilan almashtirilmaydi. JSON faqat
            metama'lumotlarni oladi — fayllarning o'zi qurilmada yoki Supabase'da qoladi.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button type="button" onClick={onExport} className={btnGhost}>
              <Icon name="download" className="h-4 w-4" />
              JSON eksport ({tasks.length} + {mdo.length})
            </button>
            <button type="button" onClick={() => fileRef.current?.click()} className={btnGhost}>
              <Icon name="upload" className="h-4 w-4" />
              JSON import
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void onImportFile(file);
              }}
              className="hidden"
            />
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 p-3.5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <Icon name="cloud" className="h-4 w-4 text-indigo-600" />
            2. Google Apps Script orqali sinxronlash
          </h3>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
            Web App havolasini bir marta kiriting. “Yuborish” avval serverdagi ma'lumotlarni olib,
            updatedAt bo'yicha birlashtiradi — eski qurilma yangi topshiriqlarni o'chira olmaydi.
          </p>

          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setUrlError("");
              }}
              placeholder="https://script.google.com/macros/s/.../exec"
              className={`${inputCls} flex-1 font-mono text-[12px]`}
              aria-label="Google Apps Script Web App havolasi"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <div className="flex gap-2">
              <button type="button" onClick={applyUrl} className={`${btnPrimary} flex-1`}>
                {syncUrl ? "Yangilash" : "Ulash"}
              </button>
              {syncUrl ? (
                <button
                  type="button"
                  onClick={() => {
                    setDraft("");
                    onSaveUrl("");
                  }}
                  className={btnGhost}
                >
                  Uzish
                </button>
              ) : null}
            </div>
          </div>
          {urlError ? (
            <p className="mt-1.5 text-[11px] font-medium text-rose-600">{urlError}</p>
          ) : null}

          {syncUrl ? (
            <>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" disabled={state.busy} onClick={onPush} className={btnPrimary}>
                  <Icon name="upload" className="h-4 w-4" />
                  Yuborish
                </button>
                <button type="button" disabled={state.busy} onClick={onPull} className={btnGhost}>
                  <Icon name="download" className="h-4 w-4" />
                  Olish
                </button>
              </div>
              <label className="mt-3 flex min-h-[44px] items-center gap-2 text-[12px] font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={(e) => onToggleAuto(e.target.checked)}
                  className="h-5 w-5 rounded border-slate-300 accent-indigo-600"
                />
                Avtomatik sinxronlash (o'zgarishdan keyin yuboriladi, ilova ochilganda olinadi)
              </label>
            </>
          ) : null}

          {state.message ? (
            <p className={`mt-2 text-[11px] font-medium ${toneCls}`}>{state.message}</p>
          ) : null}
          {state.lastAt ? (
            <p className="mt-1 text-[11px] text-slate-400">
              Oxirgi muvaffaqiyatli sinxronlash: {new Date(state.lastAt).toLocaleString()}
            </p>
          ) : null}

          <details className="mt-3 rounded-xl bg-slate-50 p-3">
            <summary className="flex min-h-[44px] cursor-pointer items-center text-[12px] font-semibold text-slate-700">
              Google Apps Script kodini ko'rish
            </summary>
            <ol className="mt-2 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-slate-500">
              <li>script.google.com → “Yangi loyiha”.</li>
              <li>Quyidagi kodni joylashtiring va saqlang.</li>
              <li>
                Deploy → New deployment → Web app · Execute as: Me · Who has access: Anyone.
              </li>
              <li>
                Berilgan <code>/exec</code> havolasini yuqoridagi maydonga qo'ying.
              </li>
            </ol>
            <pre className="thin-scroll mt-2 max-h-56 overflow-auto rounded-lg bg-slate-900 p-3 font-mono text-[10.5px] leading-relaxed text-slate-100">
              {APPS_SCRIPT_SNIPPET}
            </pre>
          </details>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
            BBIT murojaatlari ham shu faylda saqlanadi — eski Apps Script kodini yuqoridagi yangi
            variant bilan almashtirib, qayta deploy qiling.
          </p>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
            Eslatma: o'chirilgan topshiriq, murojaat yoki fayl boshqa qurilmadan qayta paydo bo'lishi
            mumkin — ikkala qurilmada ham o'chiring. Sinxronlash uchun server CORS'ga ruxsat berishi
            kerak.
          </p>
        </section>

        <section className="rounded-2xl border border-slate-200 p-3.5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <Icon name="file" className="h-4 w-4 text-indigo-600" />
            3. Fayllar uchun Supabase Storage
          </h3>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
            Fayl metama'lumotlari topshiriq bilan sinxronlashadi. 10 MB gacha fayllarning o'zi
            Supabase bucket'ga yuklanadi; sozlanmasa, ular shu qurilmada (IndexedDB) saqlanadi.
          </p>
          <div className="mt-3 space-y-2">
            <input
              value={storageDraft.url}
              onChange={(e) => {
                setStorageDraft((s) => ({ ...s, url: e.target.value }));
                setStorageError("");
              }}
              placeholder="https://xxxx.supabase.co"
              className={inputCls}
              aria-label="Supabase loyiha URL manzili"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <input
              value={storageDraft.key}
              onChange={(e) => {
                setStorageDraft((s) => ({ ...s, key: e.target.value }));
                setStorageError("");
              }}
              placeholder="Supabase anon public key"
              className={inputCls}
              type="password"
              aria-label="Supabase anon key"
              autoComplete="off"
            />
            <input
              value={storageDraft.bucket}
              onChange={(e) => {
                setStorageDraft((s) => ({ ...s, bucket: e.target.value }));
                setStorageError("");
              }}
              placeholder="Bucket nomi (masalan: nazorat-fayllar)"
              className={inputCls}
              aria-label="Supabase bucket nomi"
              autoCapitalize="none"
            />
            <div className="flex flex-col gap-2 sm:flex-row">
              <button type="button" onClick={applyStorage} className={`${btnPrimary} flex-1`}>
                Saqlash
              </button>
              <button
                type="button"
                onClick={() => {
                  setStorageDraft({ url: "", key: "", bucket: "" });
                  setStorageError("");
                  onSaveStorage({ url: "", key: "", bucket: "" });
                }}
                className={btnGhost}
              >
                Tozalash
              </button>
            </div>
          </div>
          {storageError ? (
            <p className="mt-1.5 text-[11px] font-medium text-rose-600">{storageError}</p>
          ) : null}
          <p className={`mt-2 text-[11px] font-medium ${storage?.url ? "text-emerald-600" : "text-slate-400"}`}>
            {storage?.url ? `Supabase ulangan: ${storage.bucket}` : "Hozircha lokal saqlash (IndexedDB)"}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
            Bucket “public” bo'lishi kerak. Kalit faqat shu qurilmada saqlanadi va bulutga yuborilmaydi.
          </p>
        </section>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/*  Mobil pastki navigatsiya                                           */
/* ------------------------------------------------------------------ */

function BottomNav({ view, onView, onAdd, onSvodka }) {
  const tab =
    "flex min-h-[56px] select-none flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[10px] font-semibold transition active:bg-slate-100";
  return (
    <nav
      className="safe-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 pt-0.5 backdrop-blur-md md:hidden"
      aria-label="Tezkor navigatsiya"
    >
      <div className="grid grid-cols-4">
        <button
          type="button"
          onClick={() => onView("table")}
          className={`${tab} ${view === "table" ? "text-indigo-700" : "text-slate-500"}`}
          aria-current={view === "table" ? "page" : undefined}
        >
          <span
            className={`grid h-6 w-10 place-items-center rounded-lg ${
              view === "table" ? "bg-indigo-50" : ""
            }`}
          >
            <Icon name="table" className="h-[18px] w-[18px]" />
          </span>
          Jadval
        </button>
        <button
          type="button"
          onClick={() => onView("board")}
          className={`${tab} ${view === "board" ? "text-indigo-700" : "text-slate-500"}`}
          aria-current={view === "board" ? "page" : undefined}
        >
          <span
            className={`grid h-6 w-10 place-items-center rounded-lg ${
              view === "board" ? "bg-indigo-50" : ""
            }`}
          >
            <Icon name="board" className="h-[18px] w-[18px]" />
          </span>
          Doska
        </button>
        <button type="button" onClick={onAdd} className={`${tab} text-indigo-700`}>
          <span className="grid h-7 w-11 place-items-center rounded-lg bg-indigo-600 text-white shadow-sm">
            <Icon name="plus" className="h-4 w-4" />
          </span>
          Yangi
        </button>
        <button type="button" onClick={onSvodka} className={`${tab} text-slate-500`}>
          <span className="grid h-6 w-10 place-items-center rounded-lg">
            <Icon name="sparkles" className="h-[18px] w-[18px]" />
          </span>
          Svodka
        </button>
      </div>
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/*  Fayl komponentlari                                                */
/* ------------------------------------------------------------------ */

const fileIconCls =
  "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 md:h-9 md:w-9";

function TypeBadge({ ext }) {
  const label = String(ext || "fayl").toUpperCase().replace("JPEG", "JPG");
  return (
    <span className="inline-flex h-6 min-w-[44px] shrink-0 items-center justify-center rounded-md bg-indigo-50 px-1.5 text-[10px] font-bold uppercase tracking-wide text-indigo-700 ring-1 ring-inset ring-indigo-100">
      {label}
    </span>
  );
}

function useFilePicker({ types = FILE_TYPES, accept = FILE_ACCEPT } = {}) {
  const [pending, setPending] = useState([]);
  const [error, setError] = useState("");

  const add = (list) => {
    if (!list.length) return;
    let message = "";
    const valid = [];
    list.forEach((file) => {
      if (file.size > MAX_FILE_SIZE) {
        message = FILE_LIMIT_MESSAGE;
        return;
      }
      if (!types.includes(fileExt(file.name))) {
        message =
          types === IMAGE_TYPES
            ? "Faqat PNG, JPG yoki JPEG rasm biriktirish mumkin."
            : "Fayl turi qo'llanmaydi. Faqat PDF, DOCX, XLSX, PNG, JPG va ZIP.";
        return;
      }
      valid.push(file);
    });
    setError(message);
    if (valid.length) setPending((prev) => [...prev, ...valid]);
  };

  const remove = (index) => setPending((prev) => prev.filter((_, i) => i !== index));
  const reset = () => {
    setPending([]);
    setError("");
  };

  return { pending, error, add, remove, reset, accept };
}

function FilePicker({
  picker,
  label = "Fayl biriktirish",
  hint = "PDF, DOCX, XLSX, PNG, JPG, ZIP · har biri 10 MB gacha",
  showList = true,
}) {
  const inputRef = useRef(null);
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className={`${btnGhost} w-full`}
        title="PDF, DOCX, XLSX, PNG, JPG yoki ZIP — har biri 10 MB gacha"
      >
        <Icon name="clip" className="h-4 w-4 text-indigo-600" />
        {label}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={picker.accept || FILE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = "";
          picker.add(list);
        }}
      />
      <p className="mt-1 text-[11px] text-slate-400">{hint}</p>
      {picker.error ? (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] font-semibold leading-snug text-rose-700"
        >
          {picker.error}
        </p>
      ) : null}
      {showList && picker.pending.length ? (
        <ul className="mt-2 space-y-1.5">
          {picker.pending.map((file, index) => (
            <li
              key={`${file.name}-${file.size}-${index}`}
              className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1"
            >
              <TypeBadge ext={fileExt(file.name)} />
              <span className="min-w-0 flex-1 truncate text-[12px] text-slate-700">{file.name}</span>
              <span className="shrink-0 text-[10.5px] tabular-nums text-slate-400">
                {formatBytes(file.size)}
              </span>
              <button
                type="button"
                onClick={() => picker.remove(index)}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 md:h-9 md:w-9"
                aria-label={`${file.name} ni olib tashlash`}
              >
                <Icon name="x" className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function StoredFileRow({ file, taskTitle, onOpenTask, onDownload, onPreview, onDelete }) {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2">
      <TypeBadge ext={file.ext || fileExt(file.name)} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-medium text-slate-700">{file.name}</p>
        <p className="text-[10.5px] text-slate-400">
          {formatBytes(file.size)} · {fmtStamp(file.uploadedAt)}
          {file.district ? ` · ${file.district}` : ""}
          {file.storage === "supabase" ? " · Supabase" : file.storage === "memory" ? " · vaqtincha" : ""}
        </p>
        {file.note ? (
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-500">{file.note}</p>
        ) : null}
        {taskTitle ? (
          <button
            type="button"
            onClick={onOpenTask}
            className="mt-0.5 block max-w-full truncate text-left text-[10.5px] font-medium text-indigo-600 hover:underline"
          >
            {taskTitle}
          </button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center">
        {onPreview && canPreviewFile(file) ? (
          <button type="button" onClick={() => onPreview(file)} className={fileIconCls} aria-label="Ko'rish">
            <Icon name="eye" className="h-4 w-4" />
          </button>
        ) : null}
        <button type="button" onClick={() => onDownload(file)} className={fileIconCls} aria-label="Yuklab olish">
          <Icon name="download" className="h-4 w-4" />
        </button>
        {onDelete ? (
          <button
            type="button"
            onClick={() => onDelete(file)}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 md:h-9 md:w-9"
            aria-label="Faylni o'chirish"
          >
            <Icon name="trash" className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </li>
  );
}

function TaskDetailModal({ task, onClose, onEdit, onSubmit, onDownload, onPreview, onDeleteFile }) {
  const files = task.files || [];
  const outgoing = files.filter((f) => f.direction === "out");
  const incoming = files.filter((f) => f.direction === "in");
  const dl = deadlineInfo(task);

  return (
    <Modal
      title="Topshiriq tafsilotlari"
      subtitle={task.title}
      icon="clip"
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose}>
            Yopish
          </button>
          <button type="button" className={btnPrimary} onClick={onSubmit}>
            <Icon name="send" className="h-4 w-4" />
            Javob / Fayl yuborish
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-2xl border border-slate-200 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={task.status} />
            <PriorityChip priority={task.priority} />
            <CategoryChip category={task.category} />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-[12px]">
            <div>
              <dt className="text-slate-400">Tumanlar</dt>
              <dd className="font-medium leading-snug text-slate-700">{districtsLabel(task)}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Muddat</dt>
              <dd className="font-medium text-slate-700">
                {fmtDate(task.deadline)} <span className={dl.cls}>· {dl.text}</span>
              </dd>
            </div>
          </dl>
          {task.nextStep ? (
            <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[12px] leading-relaxed text-slate-600">
              <span className="font-semibold text-slate-700">Keyingi qadam: </span>
              {task.nextStep}
            </p>
          ) : null}
          <button type="button" onClick={onEdit} className={`${btnGhost} mt-3`}>
            <Icon name="pencil" className="h-4 w-4" />
            Tahrirlash
          </button>
        </div>

        <section>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <Icon name="upload" className="h-4 w-4 text-indigo-600" />
            Topshiriq fayllari ({outgoing.length})
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">Admin → Tuman · yo'riqnoma va shablonlar</p>
          {outgoing.length ? (
            <ul className="mt-2 space-y-2">
              {outgoing.map((file) => (
                <StoredFileRow
                  key={file.id}
                  file={file}
                  onDownload={onDownload}
                  onPreview={onPreview}
                  onDelete={() => onDeleteFile(task.id, file)}
                />
              ))}
            </ul>
          ) : (
            <p className="mt-2 rounded-xl border border-dashed border-slate-300 px-3 py-4 text-center text-[11px] text-slate-400">
              Hali fayl biriktirilmagan
            </p>
          )}
        </section>

        <section>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <Icon name="send" className="h-4 w-4 text-emerald-600" />
            Tuman javob fayllari ({incoming.length})
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">Tuman → Admin · hisobot va javoblar</p>
          {incoming.length ? (
            <ul className="mt-2 space-y-2">
              {incoming.map((file) => (
                <StoredFileRow
                  key={file.id}
                  file={file}
                  onDownload={onDownload}
                  onPreview={onPreview}
                  onDelete={() => onDeleteFile(task.id, file)}
                />
              ))}
            </ul>
          ) : (
            <p className="mt-2 rounded-xl border border-dashed border-slate-300 px-3 py-4 text-center text-[11px] text-slate-400">
              Tuman hali javob yubormagan
            </p>
          )}
        </section>
      </div>
    </Modal>
  );
}

function SubmissionModal({ task, tasks, onClose, onSubmit }) {
  const [taskId, setTaskId] = useState(task?.id || tasks[0]?.id || "");
  const selected = task || tasks.find((t) => t.id === taskId) || null;
  const [district, setDistrict] = useState(task?.districts?.[0] || DISTRICTS[0]);
  const [comment, setComment] = useState("");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const picker = useFilePicker();

  const submit = async (e) => {
    e.preventDefault();
    if (!selected) {
      setFormError("Topshiriqni tanlang");
      return;
    }
    if (!picker.pending.length) {
      setFormError("Kamida bitta javob faylini biriktiring");
      return;
    }
    setFormError("");
    setBusy(true);
    try {
      await onSubmit(selected, { district, comment: comment.trim(), files: picker.pending });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Javob / Fayl yuborish"
      subtitle={selected ? selected.title : "Tuman hisobotini yuborish"}
      icon="send"
      onClose={onClose}
      width="max-w-xl"
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose}>
            Bekor qilish
          </button>
          <button type="submit" form="response-form" disabled={busy} className={btnPrimary}>
            <Icon name="send" className="h-4 w-4" />
            {busy ? "Yuborilmoqda…" : "Javobni yuborish"}
          </button>
        </>
      }
    >
      <form id="response-form" onSubmit={submit} className="space-y-3">
        {!task ? (
          <div>
            <label htmlFor="response-task" className="mb-1 block text-xs font-semibold text-slate-600">
              Topshiriq
            </label>
            <select
              id="response-task"
              className={selectCls}
              value={taskId}
              onChange={(e) => {
                setTaskId(e.target.value);
                const next = tasks.find((t) => t.id === e.target.value);
                if (next) setDistrict(next.districts?.[0] || DISTRICTS[0]);
              }}
            >
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div>
          <label htmlFor="response-district" className="mb-1 block text-xs font-semibold text-slate-600">
            Tuman
          </label>
          <select
            id="response-district"
            className={selectCls}
            value={district}
            onChange={(e) => setDistrict(e.target.value)}
          >
            {DISTRICTS.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="response-comment" className="mb-1 block text-xs font-semibold text-slate-600">
            Izoh
          </label>
          <textarea
            id="response-comment"
            rows={3}
            className={`${inputCls} resize-y`}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Bajarilgan ish yoki hisobot bo'yicha izoh"
          />
        </div>

        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-600">Hisobot fayllari</span>
          <FilePicker picker={picker} label="Javob faylini biriktirish" />
        </div>

        {formError ? (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-700">
            {formError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function FilesView({ tasks, tab, onTab, onQuickSubmit, onOpenTask, onDownload, onPreview, onDeleteFile }) {
  const all = useMemo(
    () =>
      tasks.flatMap((task) =>
        (task.files || []).map((file) => ({ ...file, taskId: task.id, taskTitle: task.title }))
      ),
    [tasks]
  );
  const outgoing = all.filter((f) => f.direction === "out");
  const incoming = all.filter((f) => f.direction === "in");
  const list = tab === "in" ? incoming : outgoing;

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          <div className="grid w-full grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 sm:w-auto">
            <button
              type="button"
              onClick={() => onTab("out")}
              aria-pressed={tab === "out"}
              className={`min-h-[44px] rounded-lg px-3 text-[12px] font-semibold transition ${
                tab === "out" ? "bg-white text-indigo-700 shadow-sm" : "text-slate-500 hover:text-slate-700"
              }`}
            >
              Yuborilgan ({outgoing.length})
            </button>
            <button
              type="button"
              onClick={() => onTab("in")}
              aria-pressed={tab === "in"}
              className={`min-h-[44px] rounded-lg px-3 text-[12px] font-semibold transition ${
                tab === "in" ? "bg-white text-indigo-700 shadow-sm" : "text-slate-500 hover:text-slate-700"
              }`}
            >
              Qabul qilingan ({incoming.length})
            </button>
          </div>
          <button type="button" onClick={onQuickSubmit} className={`${btnPrimary} w-full sm:ml-auto sm:w-auto`}>
            <Icon name="send" className="h-4 w-4" />
            Javob / Fayl yuborish
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-card">
        <h2 className="text-sm font-semibold text-slate-800">
          {tab === "in" ? "Qabul qilingan tuman fayllari" : "Yuborilgan topshiriq fayllari"}
        </h2>
        <p className="mt-0.5 text-[11px] text-slate-400">
          {tab === "in" ? "Tuman → Admin" : "Admin → Tuman"} · {list.length} ta fayl
        </p>
        {list.length ? (
          <ul className="mt-3 space-y-2">
            {list.map((file) => (
              <StoredFileRow
                key={file.id}
                file={file}
                taskTitle={file.taskTitle}
                onOpenTask={() => onOpenTask(file.taskId)}
                onDownload={onDownload}
                onPreview={onPreview}
                onDelete={() => onDeleteFile(file.taskId, file)}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-3 rounded-xl border border-dashed border-slate-300 px-3 py-8 text-center text-[11px] text-slate-400">
            Hozircha fayl yo'q
          </p>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  BBIT murojaatlari (tuman → admin)                                  */
/* ------------------------------------------------------------------ */

function MdoModal({ onClose, onSubmit }) {
  const [form, setForm] = useState({
    district: DISTRICTS[0],
    type: MDO_TYPES[0],
    dmt: "",
    person: "",
    comment: "",
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const images = useFilePicker({ types: IMAGE_TYPES, accept: IMAGE_ACCEPT });
  const docs = useFilePicker();
  const [thumbs, setThumbs] = useState([]);

  useEffect(() => {
    const list = images.pending.map((file) => ({ name: file.name, url: URL.createObjectURL(file) }));
    setThumbs(list);
    return () => list.forEach((item) => URL.revokeObjectURL(item.url));
  }, [images.pending]);

  const set = (key) => (e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const submit = async (e) => {
    e.preventDefault();
    const next = {};
    if (!form.dmt.trim()) next.dmt = "DMTT raqami yoki nomini kiriting";
    if (!form.person.trim()) next.person = "F.I.Sh. / JSHSHIR / ID ni kiriting";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      await onSubmit(
        {
          ...form,
          dmt: form.dmt.trim(),
          person: form.person.trim(),
          comment: form.comment.trim(),
        },
        [...images.pending, ...docs.pending]
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="BBIT murojaat yuborish"
      subtitle="DMTT bo'yicha murojaat · bbit.uz · tuman → admin"
      icon="send"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose}>
            Bekor qilish
          </button>
          <button type="submit" form="mdo-form" disabled={saving} className={btnPrimary}>
            <Icon name="send" className="h-4 w-4" />
            {saving ? "Yuborilmoqda…" : "BBIT murojaatini yuborish"}
          </button>
        </>
      }
    >
      <form id="mdo-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="mdo-district" className="mb-1 block text-xs font-semibold text-slate-600">
            Tuman
          </label>
          <select id="mdo-district" className={selectCls} value={form.district} onChange={set("district")}>
            {DISTRICTS.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="mdo-type" className="mb-1 block text-xs font-semibold text-slate-600">
            Murojaat turi
          </label>
          <select id="mdo-type" className={selectCls} value={form.type} onChange={set("type")}>
            {MDO_TYPES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="mdo-dmt" className="mb-1 block text-xs font-semibold text-slate-600">
            DMTT raqami / nomi <span className="text-rose-500">*</span>
          </label>
          <input
            id="mdo-dmt"
            className={inputCls}
            value={form.dmt}
            onChange={set("dmt")}
            placeholder="Masalan: 12-DMTT yoki “Bola” nomli DMTT"
          />
          {errors.dmt ? (
            <p className="mt-1 text-[11px] font-medium text-rose-600">{errors.dmt}</p>
          ) : null}
        </div>

        <div>
          <label htmlFor="mdo-person" className="mb-1 block text-xs font-semibold text-slate-600">
            F.I.Sh. / JSHSHIR / ID <span className="text-rose-500">*</span>
          </label>
          <input
            id="mdo-person"
            className={inputCls}
            value={form.person}
            onChange={set("person")}
            placeholder="F.I.Sh., JSHSHIR yoki ID raqami"
          />
          {errors.person ? (
            <p className="mt-1 text-[11px] font-medium text-rose-600">{errors.person}</p>
          ) : null}
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="mdo-comment" className="mb-1 block text-xs font-semibold text-slate-600">
            Izoh
          </label>
          <textarea
            id="mdo-comment"
            rows={3}
            className={`${inputCls} resize-y`}
            value={form.comment}
            onChange={set("comment")}
            placeholder="Murojaat mohiyati, qo'shimcha ma'lumot"
          />
        </div>

        <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <p className="text-xs font-semibold text-slate-700">Rasmlar</p>
          <p className="mt-0.5 text-[11px] text-slate-400">PNG, JPG yoki JPEG · har biri 10 MB gacha</p>
          <FilePicker
            picker={images}
            label="Rasm biriktirish"
            hint="Tanlangan rasmlar shu zahoti ko'rinadi"
            showList={false}
          />
          {thumbs.length ? (
            <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
              {thumbs.map((thumb, index) => (
                <li key={`${thumb.name}-${index}`} className="relative">
                  <img
                    src={thumb.url}
                    alt={thumb.name}
                    className="h-20 w-full rounded-xl border border-slate-200 object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => images.remove(index)}
                    className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-full bg-slate-900/70 text-white"
                    aria-label={`${thumb.name} ni olib tashlash`}
                  >
                    <Icon name="x" className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <p className="text-xs font-semibold text-slate-700">Hujjatlar</p>
          <p className="mt-0.5 text-[11px] text-slate-400">PDF, DOCX, XLSX, ZIP · har biri 10 MB gacha</p>
          <FilePicker picker={docs} label="Hujjat biriktirish" />
        </div>
      </form>
    </Modal>
  );
}

function MdoImage({ file, onPreview }) {
  const [url, setUrl] = useState(file.url || "");

  useEffect(() => {
    if (file.url) return undefined;
    let alive = true;
    let objectUrl = "";
    void getBlob(file.id).then((blob) => {
      if (!alive || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.id, file.url]);

  return (
    <button
      type="button"
      onClick={() => onPreview(file)}
      className="h-20 w-20 overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
      aria-label={`${file.name} ni ko'rish`}
      title={file.name}
    >
      {url ? (
        <img src={url} alt={file.name} className="h-full w-full object-cover" />
      ) : (
        <span className="grid h-full w-full place-items-center text-[10px] text-slate-400">Rasm</span>
      )}
    </button>
  );
}

function MdoView({
  items,
  status,
  onStatus,
  district,
  onDistrict,
  type,
  onType,
  onAdd,
  onDownload,
  onPreview,
  onDelete,
  onStatusChange,
}) {
  const list = useMemo(
    () =>
      [...items]
        .filter((m) => status === ALL || m.status === status)
        .filter((m) => district === ALL || m.district === district)
        .filter((m) => type === ALL || m.type === type)
        .sort((a, b) => tsValue(b.updatedAt) - tsValue(a.updatedAt)),
    [items, status, district, type]
  );

  const count = (value) => (value === ALL ? items.length : items.filter((m) => m.status === value).length);

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-800">BBIT murojaatlari</h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              bbit.uz · DMTT bo'yicha murojaatlar · tuman → admin · {items.length} ta
            </p>
          </div>
          <button type="button" onClick={onAdd} className={`${btnPrimary} w-full sm:ml-auto sm:w-auto`}>
            <Icon name="send" className="h-4 w-4" />
            BBIT murojaat yuborish
          </button>
        </div>

        <div className="mt-3 grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
          {[ALL, ...MDO_STATUSES].map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => onStatus(value)}
              aria-pressed={status === value}
              className={`min-h-[44px] rounded-lg px-1 text-[11px] font-semibold transition ${
                status === value ? "bg-white text-indigo-700 shadow-sm" : "text-slate-500 hover:text-slate-700"
              }`}
            >
              {value === ALL ? "Barchasi" : value}
              <span className="ml-1 tabular-nums text-slate-400">{count(value)}</span>
            </button>
          ))}
        </div>

        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <select
            value={district}
            onChange={(e) => onDistrict(e.target.value)}
            className={selectCls}
            aria-label="Murojaat tumani bo'yicha filtr"
          >
            <option value={ALL}>Barcha tumanlar</option>
            {DISTRICTS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <select
            value={type}
            onChange={(e) => onType(e.target.value)}
            className={selectCls}
            aria-label="Murojaat turi bo'yicha filtr"
          >
            <option value={ALL}>Barcha murojaat turlari</option>
            {MDO_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
      </div>

      {list.length ? (
        <div className="space-y-2.5">
          {list.map((m) => {
            const images = (m.files || []).filter((f) => IMAGE_TYPES.includes(String(f.ext || "").toLowerCase()));
            const docs = (m.files || []).filter((f) => !IMAGE_TYPES.includes(String(f.ext || "").toLowerCase()));
            return (
              <article key={m.id} className="rounded-2xl border border-slate-200 bg-white p-3 shadow-card">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-semibold ring-1 ring-inset ${MDO_STATUS_META[m.status]}`}
                  >
                    {m.status}
                  </span>
                  <span className="inline-flex items-center rounded-md bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700 ring-1 ring-inset ring-indigo-100">
                    {m.type}
                  </span>
                  <span className="ml-auto text-[10.5px] tabular-nums text-slate-400">
                    {fmtStamp(m.createdAt)}
                  </span>
                </div>

                <p className="mt-2 text-[13px] font-semibold leading-snug text-slate-800">{m.dmt}</p>
                <p className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500">
                  <Icon name="pin" className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  {m.district}
                </p>
                {m.person ? (
                  <p className="mt-1 text-[11px] leading-snug text-slate-600">
                    <span className="text-slate-400">F.I.Sh. / JSHSHIR / ID: </span>
                    {m.person}
                  </p>
                ) : null}
                {m.comment ? (
                  <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2 text-[11.5px] leading-relaxed text-slate-600">
                    {m.comment}
                  </p>
                ) : null}

                {images.length ? (
                  <div className="thin-scroll mt-2 flex gap-2 overflow-x-auto pb-1">
                    {images.map((file) => (
                      <MdoImage key={file.id} file={file} onPreview={onPreview} />
                    ))}
                  </div>
                ) : null}

                {docs.length ? (
                  <ul className="mt-2 space-y-1.5">
                    {docs.map((file) => (
                      <li
                        key={file.id}
                        className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5"
                      >
                        <TypeBadge ext={file.ext || fileExt(file.name)} />
                        <span className="min-w-0 flex-1 truncate text-[12px] text-slate-700">{file.name}</span>
                        <span className="shrink-0 text-[10.5px] tabular-nums text-slate-400">
                          {formatBytes(file.size)}
                        </span>
                        {canPreviewFile(file) ? (
                          <button
                            type="button"
                            onClick={() => onPreview(file)}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                            aria-label="Faylni ko'rish"
                          >
                            <Icon name="eye" className="h-4 w-4" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => onDownload(file)}
                          className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                          aria-label="Yuklab olish"
                        >
                          <Icon name="download" className="h-4 w-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
                  <label htmlFor={`mdo-status-${m.id}`} className="text-[11px] font-medium text-slate-500">
                    Holat
                  </label>
                  <select
                    id={`mdo-status-${m.id}`}
                    value={m.status}
                    onChange={(e) => onStatusChange(m, e.target.value)}
                    className={`${selectCls} min-h-[44px] max-w-[170px] text-[12px]`}
                    aria-label={`${m.dmt} murojaati holati`}
                  >
                    {MDO_STATUSES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => onDelete(m)}
                    className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                    aria-label="BBIT murojaatini o'chirish"
                  >
                    <Icon name="trash" className="h-4 w-4" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center">
          <p className="text-sm font-semibold text-slate-700">BBIT murojaatlari yo'q</p>
          <p className="mt-1 text-[12px] text-slate-400">
            Filtrlarni o'zgartiring yoki tumanlar uchun yangi BBIT murojaati yuboring.
          </p>
          <button type="button" onClick={onAdd} className={`${btnPrimary} mt-3`}>
            <Icon name="send" className="h-4 w-4" />
            BBIT murojaat yuborish
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Ilova                                                              */
/* ------------------------------------------------------------------ */

export default function App() {
  const [tasks, setTasks] = useState(loadTasks);
  const [query, setQuery] = useState("");
  const [district, setDistrict] = useState(ALL);
  const [category, setCategory] = useState(ALL);
  const [status, setStatus] = useState(ALL);
  const [view, setView] = useState("table");
  const [sort, setSort] = useState({ key: "deadline", dir: "asc" });
  const [taskForm, setTaskForm] = useState(null); // { task, status }
  const [confirm, setConfirm] = useState(null); // { kind, task }
  const [svodkaOpen, setSvodkaOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncUrl, setSyncUrl] = useState(() => safeGet(SYNC_URL_KEY));
  const [autoSync, setAutoSync] = useState(() => safeGet(AUTO_SYNC_KEY) !== "0");
  const [syncState, setSyncState] = useState(() => ({
    busy: false,
    tone: "muted",
    message: "",
    lastAt: safeGet(SYNC_LAST_KEY),
  }));
  const [storageCfg, setStorageCfg] = useState(() => {
    try {
      return JSON.parse(safeGet(STORAGE_CFG_KEY) || "{}") || {};
    } catch {
      return {};
    }
  });
  const [detailId, setDetailId] = useState(null);
  const [submitFor, setSubmitFor] = useState(null); // { task } | { quick: true }
  const [filesTab, setFilesTab] = useState("out");
  const [mdo, setMdo] = useState(loadMdo);
  const [mdoOpen, setMdoOpen] = useState(false);
  const [mdoStatus, setMdoStatus] = useState(ALL);
  const [mdoDistrict, setMdoDistrict] = useState(ALL);
  const [mdoType, setMdoType] = useState(ALL);
  const [adminPin, setAdminPin] = useState(() => safeGet(ADMIN_PIN_KEY).trim());
  const [unlockedAt, setUnlockedAt] = useState(() => {
    try {
      return Number(sessionStorage.getItem(ADMIN_UNLOCK_KEY)) || 0;
    } catch {
      return 0;
    }
  });
  const [adminModal, setAdminModal] = useState(false);
  const [cloudSession, setCloudSession] = useState(null);
  const [cloudProfile, setCloudProfile] = useState(null);
  const [cloudDistricts, setCloudDistricts] = useState([]);
  const [cloudState, setCloudState] = useState({ status: "local", message: "" });
  const [cloudRefresh, setCloudRefresh] = useState(0);
  const [pinPrompt, setPinPrompt] = useState(null); // { reason, action }
  const [, setLockTick] = useState(0);

  const syncBusy = useRef(false);
  const syncedTasks = useRef(tasks);
  const syncedMdo = useRef(mdo);
  const pulledFor = useRef("");
  const tasksRef = useRef(tasks);
  const mdoRef = useRef(mdo);
  const fileRef = useRef(null);

  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  useEffect(() => {
    mdoRef.current = mdo;
  }, [mdo]);

  /* Supabase sessiyasi: kirilgandan keyin sessiya localStorage'da saqlanadi. */
  useEffect(() => {
    let alive = true;
    getSession()
      .then((session) => {
        if (alive) setCloudSession(session || null);
      })
      .catch(() => {});
    const off = onAuthChange((_event, session) => setCloudSession(session || null));
    return () => {
      alive = false;
      if (typeof off === "function") off();
    };
  }, []);

  const cloudUserId = cloudSession?.user?.id || "";

  const cloudDistrictName = useMemo(() => {
    if (!cloudProfile?.districtId) return "";
    return cloudDistricts.find((d) => d.id === cloudProfile.districtId)?.name || "";
  }, [cloudProfile, cloudDistricts]);

  /* Profil + tumanlar + topshiriqlarni bulutdan yuklash. */
  useEffect(() => {
    if (!cloudUserId) {
      setCloudProfile(null);
      setCloudDistricts([]);
      setCloudState({ status: "local", message: "" });
      return undefined;
    }

    let alive = true;
    setCloudState({ status: "loading", message: "Bulutdan yuklanmoqda…" });

    (async () => {
      try {
        const [profile, districts] = await Promise.all([
          fetchProfile(cloudUserId),
          fetchDistricts().catch(() => []),
        ]);
        const rows = await fetchCloudTasks();
        if (!alive) return;

        const districtName = profile?.districtId
          ? districts.find((d) => d.id === profile.districtId)?.name || ""
          : "";
        const normalized = rows.map(normalizeTask).filter((t) => t.title);
        const scoped =
          profile?.role === "district_admin" && districtName
            ? normalized.filter((t) => targetsDistrict(t, districtName))
            : normalized;

        setCloudProfile(profile);
        setCloudDistricts(districts);
        if (scoped.length || !tasksRef.current.length) setTasks(scoped);
        if (districtName) setDistrict(districtName);
        setCloudState({
          status: "ready",
          message: `${scoped.length} ta topshiriq markaziy bazadan yuklandi`,
        });
      } catch (error) {
        if (!alive) return;
        setCloudState({
          status: "error",
          message: `Bulutga ulanib bo'lmadi — lokal nusxa ishlatilmoqda. ${String(
            error?.message || error
          )}`,
        });
      }
    })();

    return () => {
      alive = false;
    };
  }, [cloudUserId, cloudRefresh]);

  /* Qulf 15 daqiqadan keyin avtomatik yopiladi — sarlavhadagi holat shunga mos yangilanadi. */
  useEffect(() => {
    if (!adminPin) return undefined;
    const id = setInterval(() => setLockTick((n) => n + 1), 30000);
    return () => clearInterval(id);
  }, [adminPin]);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(tasks));
    } catch {
      /* saqlash imkoni bo'lmasa jim o'tkazamiz */
    }
  }, [tasks]);

  useEffect(() => {
    try {
      localStorage.setItem(MDO_STORE_KEY, JSON.stringify(mdo));
    } catch {
      /* saqlash imkoni bo'lmasa jim o'tkazamiz */
    }
  }, [mdo]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);

  const notify = (message, tone = "ok") => setToast({ id: Date.now(), message, tone });

  const handleCloudSignIn = async (email, password) => {
    try {
      setCloudState({ status: "loading", message: "Kirilmoqda…" });
      await signInWithPassword(email, password);
      notify("Supabase hisobiga kirdingiz");
      return { ok: true };
    } catch (error) {
      const message = String(error?.message || error);
      setCloudState({ status: "error", message });
      return { ok: false, message };
    }
  };

  const handleCloudSignOut = async () => {
    await signOutCloud();
    setCloudProfile(null);
    setCloudDistricts([]);
    setCloudState({ status: "local", message: "Bulutdan chiqdingiz — lokal nusxa ishlatilmoqda" });
    notify("Supabase hisobidan chiqdingiz", "warn");
  };

  const pushTaskToCloud = async (task) => {
    const userId = cloudSession?.user?.id;
    if (!userId) return;
    try {
      const remote = await updateCloudTask(task, userId);
      if (remote) {
        setTasks((prev) =>
          prev.map((t) => (t.id === task.id ? { ...t, id: remote.id || t.id } : t))
        );
      }
      setCloudState({ status: "ready", message: "Bulutga saqlandi" });
    } catch (error) {
      setCloudState({ status: "error", message: String(error?.message || error) });
    }
  };

  const stats = useMemo(() => {
    const total = tasks.length;
    const dueToday = tasks.filter(isDueToday).length;
    const overdue = tasks.filter(isOverdue).length;
    const progress = tasks.filter((t) => t.status === "Jarayonda").length;
    const done = tasks.filter((t) => t.status === "Bajarildi").length;
    return { total, dueToday, overdue, progress, done };
  }, [tasks]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((t) => {
      if (district !== ALL && !targetsDistrict(t, district)) return false;
      if (category !== ALL && t.category !== category) return false;
      if (status !== ALL && t.status !== status) return false;
      if (!q) return true;
      return [t.title, districtsLabel(t), t.category, t.nextStep]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [tasks, query, district, category, status]);

  const sorted = useMemo(() => {
    const dir = sort.dir === "asc" ? 1 : -1;
    const value = (t) => {
      if (sort.key === "deadline") return parseKey(t.deadline).getTime();
      if (sort.key === "district") return districtsLabel(t).toLowerCase();
      if (sort.key === "status") return STATUSES.indexOf(t.status);
      if (sort.key === "priority") return PRIORITIES.indexOf(t.priority);
      return String(t[sort.key] || "").toLowerCase();
    };
    return [...filtered].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return 0;
    });
  }, [filtered, sort]);

  const filtersActive =
    query.trim() !== "" || district !== ALL || category !== ALL || status !== ALL;

  const toggleSort = (key) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));

  const resetFilters = () => {
    setQuery("");
    setDistrict(ALL);
    setCategory(ALL);
    setStatus(ALL);
  };

  const persistFile = async (file, direction, extra = {}) => {
    const meta = {
      id: newFileId(),
      name: file.name,
      size: file.size,
      type: file.type || "",
      ext: fileExt(file.name),
      direction,
      uploadedAt: new Date().toISOString(),
      storage: "local",
      url: "",
      district: "",
      note: "",
      ...extra,
    };

    const base = String(storageCfg.url || "").replace(/\/+$/, "");
    if (base && storageCfg.key && storageCfg.bucket) {
      try {
        const path = `nazorat/${meta.id}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
        const response = await fetch(
          `${base}/storage/v1/object/${storageCfg.bucket}/${path}`,
          {
            method: "POST",
            headers: {
              apikey: storageCfg.key,
              Authorization: `Bearer ${storageCfg.key}`,
              "x-upsert": "true",
              "Content-Type": file.type || "application/octet-stream",
            },
            body: file,
          }
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        meta.storage = "supabase";
        meta.url = `${base}/storage/v1/object/public/${storageCfg.bucket}/${path}`;
        return meta;
      } catch {
        notify("Supabase'ga yuklab bo'lmadi — fayl shu qurilmada saqlandi.", "warn");
      }
    }

    meta.storage = await saveBlob(meta.id, file);
    return meta;
  };

  const adminOpen = !adminPin || (unlockedAt > 0 && Date.now() - unlockedAt < ADMIN_UNLOCK_MS);

  const markUnlocked = () => {
    const ts = Date.now();
    setUnlockedAt(ts);
    try {
      sessionStorage.setItem(ADMIN_UNLOCK_KEY, String(ts));
    } catch {
      /* jim */
    }
  };

  const lockAdmin = () => {
    setUnlockedAt(0);
    try {
      sessionStorage.removeItem(ADMIN_UNLOCK_KEY);
    } catch {
      /* jim */
    }
    notify("Admin rejimi qulflandi", "warn");
  };

  const saveAdminPin = (value) => {
    setAdminPin(value);
    try {
      localStorage.setItem(ADMIN_PIN_KEY, value);
    } catch {
      /* jim */
    }
    markUnlocked();
    notify("Admin PIN-kodi saqlandi");
  };

  /* PIN-kodni o'chirish — topshiriqlar va BBIT murojaatlari tegmaydi. */
  const resetAdminPin = () => {
    setAdminPin("");
    try {
      localStorage.removeItem(ADMIN_PIN_KEY);
    } catch {
      /* jim */
    }
    setUnlockedAt(0);
    try {
      sessionStorage.removeItem(ADMIN_UNLOCK_KEY);
    } catch {
      /* jim */
    }
    notify("Admin PIN-kodi o'chirildi — yangi PIN-kod o'rnatishingiz mumkin", "warn");
  };

  /* PIN-faqat admin amallarida so'raladi; tuman javoblari va BBIT yuborish ochiq qoladi. */
  const requireAdmin = (reason, action) => {
    if (adminOpen) {
      markUnlocked();
      action();
      return;
    }
    setPinPrompt({ reason, action });
  };

  const confirmPinPrompt = () => {
    const pending = pinPrompt;
    markUnlocked();
    setPinPrompt(null);
    notify("Admin rejimi ochildi");
    if (pending) pending.action();
  };

  const saveTask = async (data, pendingFiles = []) => {
    const newFiles = [];
    for (const file of pendingFiles) {
      newFiles.push(await persistFile(file, "out"));
    }

    const editing = Boolean(taskForm?.task);
    const scopedData =
      cloudProfile?.role === "district_admin" &&
      cloudDistrictName &&
      !(data.districts || []).length
        ? { ...data, districts: [cloudDistrictName] }
        : data;

    let saved;
    if (editing) {
      saved = normalizeTask({
        ...taskForm.task,
        ...scopedData,
        files: [...(taskForm.task.files || []), ...newFiles],
        updatedAt: new Date().toISOString(),
      });
      setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
      notify(
        newFiles.length
          ? `Topshiriq yangilandi, ${newFiles.length} ta fayl qo'shildi`
          : "Topshiriq yangilandi"
      );
    } else {
      saved = normalizeTask({
        ...scopedData,
        id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        files: newFiles,
      });
      setTasks((prev) => [saved, ...prev]);
      notify(newFiles.length ? "Topshiriq va fayllar qo'shildi" : "Yangi topshiriq qo'shildi");
    }
    setTaskForm(null);

    const userId = cloudSession?.user?.id;
    if (!userId) return;

    try {
      const remote = editing
        ? await updateCloudTask(saved, userId)
        : await createCloudTask(saved, userId);
      if (remote?.id) {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === saved.id ? normalizeTask({ ...t, id: remote.id }) : t
          )
        );
      }
      setCloudState({ status: "ready", message: "Bulutga saqlandi" });
    } catch (error) {
      setCloudState({ status: "error", message: String(error?.message || error) });
      notify("Bulutga saqlanmadi — nusxa shu qurilmada qoldi", "warn");
    }
  };

  const submitResponse = async (task, { district, comment, files }) => {
    const metas = [];
    for (const file of files) {
      metas.push(await persistFile(file, "in", { district, note: comment }));
    }
    const updatedTask = normalizeTask({
      ...task,
      files: [...(task.files || []), ...metas],
      updatedAt: new Date().toISOString(),
    });
    setTasks((prev) => prev.map((t) => (t.id === task.id ? updatedTask : t)));
    setSubmitFor(null);
    notify(`${metas.length} ta javob fayli yuborildi`);
    void pushTaskToCloud(updatedTask);
  };

  const submitMdo = async (data, pendingFiles = []) => {
    const metas = [];
    for (const file of pendingFiles) {
      metas.push(await persistFile(file, "in", { district: data.district }));
    }
    const record = normalizeMdo({ ...data, id: `mdo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, files: metas });
    setMdo((prev) => [record, ...prev]);
    setMdoOpen(false);
    setView("mdo");
    setMdoStatus(ALL);
    setMdoDistrict(ALL);
    setMdoType(ALL);
    notify("BBIT murojaati yuborildi");
  };

  const changeMdoStatus = (item, value) => {
    setMdo((prev) =>
      prev.map((m) =>
        m.id === item.id ? { ...m, status: value, updatedAt: new Date().toISOString() } : m
      )
    );
    notify(`BBIT murojaati holati: ${value}`);
  };

  const deleteMdo = (item) => {
    setMdo((prev) => prev.filter((m) => m.id !== item.id));
    (item.files || []).forEach((file) => {
      if (file.storage !== "supabase") void removeBlob(file.id);
    });
    setConfirm(null);
    notify("BBIT murojaati o'chirildi", "warn");
  };

  const deleteTaskFile = (taskId, file) => {
    setTasks((prev) =>
      prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              files: (t.files || []).filter((f) => f.id !== file.id),
              updatedAt: new Date().toISOString(),
            }
          : t
      )
    );
    if (file.storage !== "supabase") void removeBlob(file.id);
    notify("Fayl o'chirildi", "warn");
  };

  const fileUrl = async (file) => {
    if (file.url) return file.url;
    const blob = await getBlob(file.id);
    return blob ? URL.createObjectURL(blob) : "";
  };

  const downloadFile = async (file) => {
    try {
      const url = await fileUrl(file);
      if (!url) {
        notify("Fayl bu qurilmada yo'q. Uni qayta yuklang yoki Supabase Storage sozlang.", "warn");
        return;
      }
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      if (file.url) {
        link.target = "_blank";
        link.rel = "noopener";
      }
      document.body.appendChild(link);
      link.click();
      link.remove();
      if (!file.url) setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      notify("Faylni yuklab olib bo'lmadi", "err");
    }
  };

  const previewFile = async (file) => {
    try {
      const url = await fileUrl(file);
      if (!url) {
        notify("Faylni ko'rsatib bo'lmadi — fayl bu qurilmada yo'q.", "warn");
        return;
      }
      window.open(url, "_blank", "noopener");
      if (!file.url) setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      notify("Faylni ochib bo'lmadi", "err");
    }
  };

  const saveStorageCfg = (cfg) => {
    setStorageCfg(cfg);
    try {
      localStorage.setItem(STORAGE_CFG_KEY, JSON.stringify(cfg));
    } catch {
      /* jim */
    }
    notify(cfg.url ? "Fayl saqlash sozlamalari saqlandi" : "Fayl saqlash sozlamalari tozalandi");
  };

  const deleteTask = (task) => {
    setTasks((prev) => prev.filter((t) => t.id !== task.id));
    setConfirm(null);
    notify("Topshiriq o'chirildi", "warn");
    if (cloudSession?.user?.id) {
      deleteCloudTask(task.id).catch((error) => {
        setCloudState({ status: "error", message: String(error?.message || error) });
        notify("Bulutdan o'chirilmadi — lokal ro'yxatdan olib tashlandi", "warn");
      });
    }
  };

  const moveTask = (task, nextValue) => {
    const moved = normalizeTask({
      ...task,
      status: nextValue,
      updatedAt: new Date().toISOString(),
    });
    setTasks((prev) => prev.map((t) => (t.id === task.id ? moved : t)));
    notify(`Holat: ${nextValue}`);
    void pushTaskToCloud(moved);
  };

  const resetDemo = () => {
    setTasks(demoTasks());
    resetFilters();
    setConfirm(null);
    notify("Namunaviy ma'lumotlar tiklandi");
  };

  const exportCSV = () => {
    if (!filtered.length) return notify("Eksport qilish uchun topshiriq yo'q", "warn");
    const head = [
      "Topshiriq nomi",
      "Tumanlar",
      "Yo'nalish",
      "Muddat",
      "Muhimlik",
      "Holat",
      "Keyingi qadam",
    ];
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = sorted.map((t) =>
      [
        t.title,
        districtsLabel(t),
        t.category,
        fmtDate(t.deadline),
        t.priority,
        t.status,
        t.nextStep,
      ].map(esc)
    );
    const csv = `\uFEFF${[head.map(esc), ...rows].map((r) => r.join(",")).join("\r\n")}`;
    download(`topshiriqlar_${todayKey()}.csv`, csv, "text/csv;charset=utf-8");
    notify(`${sorted.length} ta topshiriq CSV faylga yuklandi`);
  };

  const exportJSON = () => {
    if (!tasks.length && !mdo.length) return notify("Zaxira uchun ma'lumot yo'q", "warn");
    download(
      `nazorat_zaxira_${todayKey()}.json`,
      JSON.stringify(
        { exportedAt: new Date().toISOString(), version: 2, tasks, mdo },
        null,
        2
      ),
      "application/json;charset=utf-8"
    );
    notify(
      `${tasks.length} ta topshiriq va ${mdo.length} ta BBIT murojaati JSON zaxiraga yuklandi`
    );
  };

  const importFromFile = async (file) => {
    if (!file) return 0;
    try {
      const parsed = JSON.parse(await file.text());
      const taskArr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.tasks)
          ? parsed.tasks
          : null;
      const mdoArr = Array.isArray(parsed?.mdo) ? parsed.mdo : null;
      if (!taskArr && !mdoArr) throw new Error("format");
      const importedTasks = (taskArr || []).map(normalizeTask).filter((t) => t.title);
      const importedMdo = (mdoArr || []).map(normalizeMdo).filter((m) => m.dmt || m.person);
      if (!importedTasks.length && !importedMdo.length) throw new Error("empty");

      /* Import ham updatedAt bo'yicha birlashtiradi: zaxira fayl qurilmadagi
       * yangiroq yozuvni bosmaydi, faqat yetishmayotgan/eski nusxalarni to'ldiradi. */
      const mergedTasks = importedTasks.length
        ? mergeTaskLists(tasksRef.current, importedTasks)
        : tasksRef.current;
      const mergedMdo = importedMdo.length
        ? mergeMdoLists(mdoRef.current, importedMdo)
        : mdoRef.current;
      if (importedTasks.length) setTasks(mergedTasks);
      if (importedMdo.length) {
        setMdo(mergedMdo);
        setMdoStatus(ALL);
        setMdoDistrict(ALL);
        setMdoType(ALL);
      }
      resetFilters();
      notify(
        `${mergedTasks.length} ta topshiriq va ${mergedMdo.length} ta BBIT murojaati import qilindi`
      );
      return mergedTasks.length + mergedMdo.length;
    } catch {
      notify("Faylni o'qib bo'lmadi. To'g'ri JSON zaxira faylini tanlang.", "err");
      return 0;
    }
  };

  const importJSON = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void importFromFile(file);
  };

  const copySvodka = async (text) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      setCopied(true);
      notify("Svodka matni nusxalandi");
    } catch {
      notify("Nusxalash imkoni bo'lmadi — matnni qo'lda belgilang", "err");
    }
  };

  /* ---------------- Sinxronlash (Google Apps Script / JSON) ---------------- */

  const callSync = async (payload) => {
    if (!syncUrl) throw new Error("sinxronlash havolasi kiritilmagan");
    const res = payload
      ? await fetch(syncUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(payload),
          redirect: "follow",
        })
      : await fetch(syncUrl, { method: "GET", redirect: "follow", cache: "no-store" });
    if (!res.ok) throw new Error(`server HTTP ${res.status} qaytardi`);
    const text = (await res.text()).trim();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("server JSON qaytarmadi (Web App ruxsatini tekshiring)");
    }
  };

  /* Yagona sinxronlash yo'li: avval server nusxasi olinadi, so'ng updatedAt bo'yicha
   * birlashtiriladi. Yangiroq nusxa hech qachon eskisi bilan almashtirilmaydi. */
  const runSync = async ({ push = false, silent = false } = {}) => {
    if (!syncUrl || syncBusy.current) return;
    syncBusy.current = true;
    setSyncState((s) => ({
      ...s,
      busy: true,
      tone: "muted",
      message: push ? "Server bilan birlashtirilmoqda…" : "Serverdan olinmoqda…",
    }));
    try {
      const data = await callSync(null);
      const remote = remoteTaskList(data);
      const remoteMdo = remoteMdoList(data);
      const merged = mergeTaskLists(tasksRef.current, remote);
      const mergedMdo = mergeMdoLists(mdoRef.current, remoteMdo);
      if (push) {
        await callSync({
          action: "push",
          tasks: merged,
          mdo: mergedMdo,
          updatedAt: new Date().toISOString(),
        });
      }

      syncedTasks.current = merged;
      syncedMdo.current = mergedMdo;
      setTasks((prev) => {
        const next = mergeTaskLists(prev, remote);
        return sameTaskSet(prev, next) ? prev : next;
      });
      setMdo((prev) => {
        const next = mergeMdoLists(prev, remoteMdo);
        return sameMdoSet(prev, next) ? prev : next;
      });

      const at = new Date().toISOString();
      try {
        localStorage.setItem(SYNC_LAST_KEY, at);
      } catch {
        /* jim */
      }
      setSyncState({
        busy: false,
        tone: "ok",
        message: push
          ? `${merged.length} ta topshiriq va ${mergedMdo.length} ta BBIT murojaati birlashtirilib, serverga yuborildi.`
          : `Serverdan ${remote.length} ta topshiriq va ${remoteMdo.length} ta BBIT murojaati olindi va birlashtirildi.`,
        lastAt: at,
      });
      if (!silent) {
        notify(
          push
            ? "Ma'lumotlar birlashtirilib yuborildi"
            : `${remote.length} ta topshiriq va ${remoteMdo.length} ta murojaat serverdan olindi`
        );
      }
    } catch (err) {
      setSyncState((s) => ({
        ...s,
        busy: false,
        tone: "err",
        message: `${push ? "Yuborib" : "Olib"} bo'lmadi: ${err.message}`,
      }));
      if (!silent) {
        notify(push ? "Sinxronlashda xatolik — havolani tekshiring" : "Serverdan olishda xatolik", "err");
      }
    } finally {
      syncBusy.current = false;
    }
  };

  const saveSyncUrl = (url) => {
    setSyncUrl(url);
    try {
      localStorage.setItem(SYNC_URL_KEY, url);
    } catch {
      /* jim */
    }
    setSyncState((s) => ({
      ...s,
      tone: url ? "ok" : "muted",
      message: url ? "Havola saqlandi. Endi “Olish” yoki “Yuborish”ni bosing." : "Bulutli sinxronlash uzildi.",
    }));
    if (!url) setAutoSync(false);
  };

  const toggleAutoSync = (value) => {
    setAutoSync(value);
    try {
      localStorage.setItem(AUTO_SYNC_KEY, value ? "1" : "0");
    } catch {
      /* jim */
    }
    if (value) pulledFor.current = "";
  };

  useEffect(() => {
    if (!syncUrl || !autoSync) return undefined;
    if (sameTaskSet(tasks, syncedTasks.current) && sameMdoSet(mdo, syncedMdo.current)) {
      return undefined;
    }
    const timer = setTimeout(() => {
      void runSync({ push: true, silent: true });
    }, 1500);
    return () => clearTimeout(timer);
  }, [tasks, mdo, syncUrl, autoSync]);

  useEffect(() => {
    if (!syncUrl || !autoSync || pulledFor.current === syncUrl) return undefined;
    pulledFor.current = syncUrl;
    void runSync({ silent: true });
    return undefined;
  }, [syncUrl, autoSync]);

  const detailTask = detailId ? tasks.find((t) => t.id === detailId) || null : null;

  const kpiCards = [
    {
      label: "Jami topshiriqlar",
      value: stats.total,
      hint: "barcha yo'nalishlar bo'yicha",
      icon: "clipboard",
      tone: "bg-slate-100 text-slate-600",
      onClick: () => {
        resetFilters();
        setView("table");
      },
      active: !filtersActive && view === "table",
    },
    {
      label: "Bugun muddati tugaydi",
      value: stats.dueToday,
      hint: fmtLong(),
      icon: "clock",
      tone: "bg-amber-50 text-amber-600",
      onClick: () => {
        resetFilters();
        setView("table");
        setSort({ key: "deadline", dir: "asc" });
      },
    },
    {
      label: "Muddati o'tganlar",
      value: stats.overdue,
      hint: "shoshilinch chora talab qiladi",
      icon: "alert",
      tone: "bg-rose-100 text-rose-600",
      danger: true,
      onClick: () => {
        resetFilters();
        setStatus("Muddati o'tgan");
        setView("table");
      },
      active: status === "Muddati o'tgan",
    },
    {
      label: "Jarayonda",
      value: stats.progress,
      hint: "ijroda bo'lgan topshiriqlar",
      icon: "refresh",
      tone: "bg-indigo-50 text-indigo-600",
      onClick: () => {
        resetFilters();
        setStatus("Jarayonda");
        setView("table");
      },
      active: status === "Jarayonda",
    },
    {
      label: "Bajarilgan",
      value: stats.done,
      hint: stats.total ? `${Math.round((stats.done / stats.total) * 100)}% yakunlangan` : "0% yakunlangan",
      icon: "check",
      tone: "bg-emerald-50 text-emerald-600",
      onClick: () => {
        resetFilters();
        setStatus("Bajarildi");
        setView("table");
      },
      active: status === "Bajarildi",
    },
  ];

  return (
    <div className="min-h-screen pb-28 md:pb-10">
      {/* Sarlavha */}
      <header className="safe-top sticky top-0 z-30 border-b border-slate-200/80 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3 sm:flex-1">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-indigo-600 to-indigo-500 text-sm font-bold text-white shadow-sm shadow-indigo-600/30">
              IT
            </span>
            <div className="min-w-0">
              <h1 className="text-[15px] font-bold leading-tight text-slate-900 sm:truncate sm:text-base">
                Mintaqaviy topshiriqlar va nazorat
              </h1>
              <p className="text-[11px] leading-snug text-slate-500 sm:truncate">
                IT va raqamlashtirish bo'limi · Namangan viloyati · {fmtLong()}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 sm:flex sm:flex-1 sm:flex-wrap sm:items-center sm:justify-end">
            <button
              type="button"
              onClick={() => setSyncOpen(true)}
              className={`${btnGhost} w-full px-2 sm:w-auto sm:px-3.5`}
              title="Ma'lumotlarni ko'chirish va sinxronlash"
              aria-label="Ma'lumotlarni ko'chirish va sinxronlash"
            >
              <Icon name="sync" className="h-4 w-4 text-indigo-600" />
              <span className="sm:hidden">Sinxron</span>
              <span className="hidden sm:inline">Sinxronlash</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCopied(false);
                setSvodkaOpen(true);
              }}
              className={`${btnGhost} w-full sm:w-auto`}
              title="Joriy holat bo'yicha matnli svodka tayyorlash"
            >
              <Icon name="sparkles" className="h-4 w-4 text-indigo-600" />
              <span className="sm:hidden">Svodka</span>
              <span className="hidden sm:inline">Svodka olish</span>
            </button>
            <button
              type="button"
              onClick={() => setAdminModal(true)}
              className={`${btnGhost} w-full px-2 sm:w-auto sm:px-3.5 ${
                adminPin && adminOpen ? "text-emerald-700" : ""
              }`}
              title={
                !adminPin
                  ? "Admin PIN-kodini o'rnatish"
                  : adminOpen
                    ? "Admin rejimi ochiq — sozlamalar"
                    : "Admin rejimi qulflangan — PIN-kod bilan ochish"
              }
              aria-label="Admin PIN-kodi sozlamalari"
            >
              <Icon
                name={adminPin ? (adminOpen ? "unlock" : "lock") : "pin"}
                className={`h-4 w-4 ${adminPin && adminOpen ? "text-emerald-600" : "text-indigo-600"}`}
              />
              <span className="sm:hidden">Admin</span>
              <span className="hidden sm:inline">
                {!adminPin ? "PIN o'rnatish" : adminOpen ? "Admin (ochiq)" : "Admin qulfi"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => requireAdmin("Yangi topshiriq qo'shish uchun PIN-kod", () => setTaskForm({ task: null }))}
              className={`${btnPrimary} w-full sm:w-auto`}
            >
              <Icon name="plus" />
              <span className="sm:hidden">Yangi</span>
              <span className="hidden sm:inline">Yangi topshiriq qo'shish</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] overflow-x-clip space-y-4 px-4 pt-4 sm:px-6 lg:px-8">
        {/* KPI */}
        <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 xl:grid-cols-5">
          {kpiCards.map((card, index) => (
            <div
              key={card.label}
              className={`min-w-0 ${
                index === kpiCards.length - 1 && kpiCards.length % 2 === 1
                  ? "col-span-2 sm:col-span-1"
                  : ""
              }`}
            >
              <KpiCard {...card} />
            </div>
          ))}
        </section>

        {/* Filtrlar */}
        <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-card sm:p-4">
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-12">
            <div className="relative col-span-2 md:col-span-4">
              <Icon
                name="search"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Topshiriq yoki tuman bo'yicha qidirish..."
                className={`${inputCls} pl-9 pr-11`}
                aria-label="Qidirish"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="absolute right-0.5 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  aria-label="Qidiruvni tozalash"
                >
                  <Icon name="x" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <div className="md:col-span-2">
              <select
                value={district}
                onChange={(e) => setDistrict(e.target.value)}
                className={selectCls}
                aria-label="Tuman bo'yicha filtr"
              >
                <option value={ALL}>Barcha tumanlar</option>
                {DISTRICTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={selectCls}
                aria-label="Yo'nalish bo'yicha filtr"
              >
                <option value={ALL}>Barcha yo'nalish</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className={selectCls}
                aria-label="Holat bo'yicha filtr"
              >
                <option value={ALL}>Barcha holatlar</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 md:col-span-2">
              <button
                type="button"
                onClick={resetFilters}
                disabled={!filtersActive}
                className={`${btnGhost} flex-1`}
                title="Filtrlarni tozalash"
              >
                <Icon name="filter" />
                Tozalash
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
              <span className="font-medium text-slate-600">
                {filtered.length} / {tasks.length} topshiriq
              </span>
              {district !== ALL ? (
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                  {district}
                </span>
              ) : null}
              {category !== ALL ? (
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                  {category}
                </span>
              ) : null}
              {status !== ALL ? (
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                  {status}
                </span>
              ) : null}
              {query ? (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600">
                  “{query}”
                </span>
              ) : null}
            </div>

            <div className="grid w-full grid-cols-4 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
              <div className="col-span-4 flex w-full rounded-xl border border-slate-200 bg-slate-50 p-0.5 sm:col-auto sm:w-auto">
                <button
                  type="button"
                  onClick={() => setView("table")}
                  className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 py-1.5 text-[12px] font-semibold transition sm:min-h-0 sm:flex-none sm:px-2.5 ${
                    view === "table"
                      ? "bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                  aria-pressed={view === "table"}
                >
                  <Icon name="table" className="h-3.5 w-3.5" />
                  <span className="sm:hidden">Jadval</span>
                  <span className="hidden sm:inline">Nazorat jadvali</span>
                </button>
                <button
                  type="button"
                  onClick={() => setView("board")}
                  className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 py-1.5 text-[12px] font-semibold transition sm:min-h-0 sm:flex-none sm:px-2.5 ${
                    view === "board"
                      ? "bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                  aria-pressed={view === "board"}
                >
                  <Icon name="board" className="h-3.5 w-3.5" />
                  <span className="sm:hidden">Doska</span>
                  <span className="hidden sm:inline">Bosqichlar doskasi</span>
                </button>
                <button
                  type="button"
                  onClick={() => setView("files")}
                  className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 py-1.5 text-[12px] font-semibold transition sm:min-h-0 sm:flex-none sm:px-2.5 ${
                    view === "files"
                      ? "bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                  aria-pressed={view === "files"}
                >
                  <Icon name="clip" className="h-3.5 w-3.5" />
                  Fayllar
                </button>
                <button
                  type="button"
                  onClick={() => setView("mdo")}
                  className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 py-1.5 text-[12px] font-semibold transition sm:min-h-0 sm:flex-none sm:px-2.5 ${
                    view === "mdo"
                      ? "bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                  aria-pressed={view === "mdo"}
                >
                  <Icon name="send" className="h-3.5 w-3.5" />
                  <span className="sm:hidden">BBIT</span>
                  <span className="hidden sm:inline">BBIT murojaatlari</span>
                </button>
              </div>

              <span className="hidden h-5 w-px bg-slate-200 sm:block" />

              <button type="button" onClick={exportCSV} className={`${btnGhost} px-2 sm:px-3.5`} title="Filtrlangan topshiriqlarni CSV ga yuklash">
                <Icon name="download" className="h-3.5 w-3.5" />
                CSV
              </button>
              <button type="button" onClick={exportJSON} className={`${btnGhost} px-2 sm:px-3.5`}                 title="Barcha topshiriq va BBIT murojaatlarini JSON zaxiraga yuklash">
                <Icon name="download" className="h-3.5 w-3.5" />
                JSON
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className={`${btnGhost} px-2 sm:px-3.5`}
                title="JSON zaxira fayldan tiklash (topshiriq + BBIT)"
              >
                <Icon name="upload" className="h-3.5 w-3.5" />
                Import
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                onChange={importJSON}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => setConfirm({ kind: "reset" })}
                className={`${btnGhost} col-span-3 sm:col-auto`}
                title="Namunaviy ma'lumotlarni qayta yuklash"
              >
                <Icon name="refresh" className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Namunaviy ma'lumotlarni tiklash</span>
                <span className="sm:hidden">Tiklash</span>
              </button>
            </div>
          </div>
        </section>

        {/* Ko'rinish */}
        {view === "table" ? (
          <TableView
            tasks={sorted}
            sort={sort}
            onSort={toggleSort}
            onEdit={(task) =>
              requireAdmin("Topshiriqni tahrirlash uchun PIN-kod", () => setTaskForm({ task }))
            }
            onDelete={(task) =>
              requireAdmin("Topshiriqni o'chirish uchun PIN-kod", () =>
                setConfirm({ kind: "delete", task })
              )
            }
            onAdvance={(task) =>
              requireAdmin("Topshiriq holatini o'zgartirish uchun PIN-kod", () =>
                moveTask(task, nextStatus(task.status))
              )
            }
            onAdd={() => requireAdmin("Yangi topshiriq qo'shish uchun PIN-kod", () => setTaskForm({ task: null }))}
            onOpen={(task) => setDetailId(task.id)}
          />
        ) : view === "board" ? (
          <KanbanView
            tasks={sorted}
            onEdit={(task) =>
              requireAdmin("Topshiriqni tahrirlash uchun PIN-kod", () => setTaskForm({ task }))
            }
            onDelete={(task) =>
              requireAdmin("Topshiriqni o'chirish uchun PIN-kod", () =>
                setConfirm({ kind: "delete", task })
              )
            }
            onMove={(task, nextValue) =>
              requireAdmin("Topshiriq holatini o'zgartirish uchun PIN-kod", () =>
                moveTask(task, nextValue)
              )
            }
            onAdd={(presetStatus) =>
              requireAdmin("Yangi topshiriq qo'shish uchun PIN-kod", () =>
                setTaskForm({ task: null, status: presetStatus })
              )
            }
            onOpen={(task) => setDetailId(task.id)}
          />
        ) : view === "files" ? (
          <FilesView
            tasks={tasks}
            tab={filesTab}
            onTab={setFilesTab}
            onQuickSubmit={() => setSubmitFor({ quick: true })}
            onOpenTask={(taskId) => setDetailId(taskId)}
            onDownload={downloadFile}
            onPreview={previewFile}
            onDeleteFile={deleteTaskFile}
          />
        ) : (
          <MdoView
            items={mdo}
            status={mdoStatus}
            onStatus={setMdoStatus}
            district={mdoDistrict}
            onDistrict={setMdoDistrict}
            type={mdoType}
            onType={setMdoType}
            onAdd={() => setMdoOpen(true)}
            onDownload={downloadFile}
            onPreview={previewFile}
            onDelete={(item) =>
              requireAdmin("BBIT murojaatini o'chirish uchun PIN-kod", () =>
                setConfirm({ kind: "mdo", item })
              )
            }
            onStatusChange={(item, value) =>
              requireAdmin("BBIT murojaati holatini o'zgartirish uchun PIN-kod", () =>
                changeMdoStatus(item, value)
              )
            }
          />
        )}

        <p className="flex flex-wrap items-center justify-center gap-1.5 pt-1 text-center text-[11px] text-slate-400">
          <Icon name="check" className="h-3.5 w-3.5 text-emerald-500" />
          {cloudSession?.user
            ? "Ma'lumotlar Supabase markaziy bazasida saqlanadi; internet uzilsa shu qurilmadagi nusxa ishlatiladi."
            : "Ma'lumotlar brauzeringizda (localStorage) saqlanadi — sahifani yangilasangiz ham yo'qolmaydi."}
        </p>
      </main>

      <BottomNav
        view={view}
        onView={setView}
        onAdd={() => requireAdmin("Yangi topshiriq qo'shish uchun PIN-kod", () => setTaskForm({ task: null }))}
        onSvodka={() => {
          setCopied(false);
          setSvodkaOpen(true);
        }}
      />

      {/* Modallar */}
      {taskForm ? (
                  <TaskModal
            task={taskForm.task}
            presetStatus={taskForm.status}
            lockedDistrict={cloudProfile?.role === "district_admin" ? cloudDistrictName : ""}
            onClose={() => setTaskForm(null)}
            onSave={saveTask}
          />
      ) : null}

      {detailTask ? (
        <TaskDetailModal
          task={detailTask}
          onClose={() => setDetailId(null)}
          onDownload={downloadFile}
          onPreview={previewFile}
          onDeleteFile={deleteTaskFile}
          onEdit={() =>
            requireAdmin("Topshiriqni tahrirlash uchun PIN-kod", () => {
              setDetailId(null);
              setTaskForm({ task: detailTask });
            })
          }
          onSubmit={() => {
            setDetailId(null);
            setSubmitFor({ task: detailTask });
          }}
        />
      ) : null}

      {submitFor ? (
        <SubmissionModal
          task={submitFor.task || null}
          tasks={tasks}
          onClose={() => setSubmitFor(null)}
          onSubmit={submitResponse}
        />
      ) : null}

      {confirm ? (
        <ConfirmModal
          title={
            confirm.kind === "reset"
              ? "Namunaviy ma'lumotlarni tiklash"
              : confirm.kind === "mdo"
                ? "BBIT murojaatini o'chirish"
                : "Topshiriqni o'chirish"
          }
          message={
            confirm.kind === "reset"
              ? "Joriy barcha topshiriqlar o'chiriladi va 8 ta namunaviy topshiriq qayta yuklanadi. Bu amalni bekor qilib bo'lmaydi."
              : confirm.kind === "mdo"
                ? `“${confirm.item.dmt}” BBIT murojaati butunlay o'chiriladi. Davom etasizmi?`
                : `“${confirm.task.title}” topshirig'i butunlay o'chiriladi. Davom etasizmi?`
          }
          confirmLabel={confirm.kind === "reset" ? "Tiklash" : "O'chirish"}
          danger={confirm.kind !== "reset"}
          onClose={() => setConfirm(null)}
          onConfirm={() =>
            confirm.kind === "reset"
              ? resetDemo()
              : confirm.kind === "mdo"
                ? deleteMdo(confirm.item)
                : deleteTask(confirm.task)
          }
        />
      ) : null}

      {adminModal ? (
        <AdminModal
          pin={adminPin}
          unlocked={adminOpen}
          onClose={() => setAdminModal(false)}
          onSetPin={saveAdminPin}
          onUnlock={() => {
            markUnlocked();
            notify("Admin rejimi ochildi");
          }}
          onLock={() => {
            lockAdmin();
            setAdminModal(false);
          }}
          onReset={resetAdminPin}
          cloud={{
            session: cloudSession,
            profile: cloudProfile,
            state: cloudState,
            districts: cloudDistricts,
            onSignIn: handleCloudSignIn,
            onSignOut: handleCloudSignOut,
            onRefresh: () => setCloudRefresh((n) => n + 1),
          }}
        />
      ) : null}

      {pinPrompt ? (
        <PinPromptModal
          reason={pinPrompt.reason}
          pin={adminPin}
          onClose={() => setPinPrompt(null)}
          onConfirm={confirmPinPrompt}
        />
      ) : null}

      {syncOpen ? (
        <SyncModal
          tasks={tasks}
          mdo={mdo}
          onClose={() => setSyncOpen(false)}
          onExport={exportJSON}
          onImportFile={importFromFile}
          syncUrl={syncUrl}
          autoSync={autoSync}
          state={syncState}
          onSaveUrl={saveSyncUrl}
          onPush={() => void runSync({ push: true })}
          onPull={() => void runSync()}
          onToggleAuto={toggleAutoSync}
          storage={storageCfg}
          onSaveStorage={saveStorageCfg}
        />
      ) : null}

      {mdoOpen ? (
        <MdoModal onClose={() => setMdoOpen(false)} onSubmit={submitMdo} />
      ) : null}

      {svodkaOpen ? (
        <SvodkaModal
          tasks={sorted}
          allTasks={tasks}
          filtersActive={filtersActive}
          copied={copied}
          onCopy={copySvodka}
          onClose={() => {
            setSvodkaOpen(false);
            setCopied(false);
          }}
        />
      ) : null}

      {/* Bildirishnoma */}
      {toast ? (
        <div           className="pointer-events-none fixed inset-x-0 bottom-28 z-[60] flex justify-center px-4 sm:bottom-6">
          <div
            className={`pointer-events-auto flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-medium text-white shadow-lg ring-1 ring-black/5 animate-slide ${
              toast.tone === "err"
                ? "bg-rose-600"
                : toast.tone === "warn"
                  ? "bg-slate-800"
                  : "bg-slate-900"
            }`}
            role="status"
          >
            <Icon
              name={toast.tone === "err" ? "alert" : "check"}
              className={`h-4 w-4 ${toast.tone === "err" ? "text-rose-100" : "text-emerald-400"}`}
            />
            {toast.message}
          </div>
        </div>
      ) : null}
    </div>
  );
}
