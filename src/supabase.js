import { createClient } from "@supabase/supabase-js";

/* ------------------------------------------------------------------ */
/*  Supabase klienti                                                   */
/* ------------------------------------------------------------------ */

export const SUPABASE_URL = "https://ubuojzuxculpjjytdwgi.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_HOJchV80AE-LKoRv3WJb0A_0qEn2PNp";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: "rtt_nazorat_supabase_auth",
  },
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value) => UUID_RE.test(String(value || ""));

/* ------------------------------------------------------------------ */
/*  Ustun nomlarini aniqlash (snake_case / camelCase farqi uchun)      */
/* ------------------------------------------------------------------ */

const FIELDS = {
  id: ["id"],
  title: ["title", "name", "task_title", "subject"],
  districts: ["districts", "district_names"],
  district: ["district", "district_name"],
  districtId: ["district_id"],
  category: ["category", "direction", "type"],
  deadline: ["deadline", "due_date", "deadline_date"],
  priority: ["priority"],
  status: ["status"],
  nextStep: ["next_step", "nextstep", "nextStep", "description", "note", "comment"],
  files: ["files", "attachments"],
  createdAt: ["created_at", "createdAt"],
  updatedAt: ["updated_at", "updatedAt"],
  owner: ["created_by", "user_id", "owner_id", "author_id"],
  profileName: ["full_name", "name", "fullname", "display_name"],
  profileRole: ["role"],
  profileDistrict: ["district_id", "district"],
  districtName: ["name", "title", "district_name", "full_name"],
};

const pick = (cols, key) => {
  const candidates = FIELDS[key] || [key];
  if (Array.isArray(cols) && cols.length) {
    const found = candidates.find((c) => cols.includes(c));
    if (found) return found;
  }
  return candidates[0];
};

const known = (cols, col) => !Array.isArray(cols) || !cols.length || cols.includes(col);

let schemaPromise = null;

const readSchema = async () => {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
    });
    if (!res.ok) return {};
    const spec = await res.json();
    const defs = spec?.definitions || spec?.components?.schemas || {};
    const out = {};
    Object.entries(defs).forEach(([table, def]) => {
      out[table] = Object.keys(def?.properties || {});
    });
    return out;
  } catch {
    return {};
  }
};

const schema = () => (schemaPromise ||= readSchema());

/* ------------------------------------------------------------------ */
/*  Auth                                                               */
/* ------------------------------------------------------------------ */

const authError = (error) => {
  const message = String(error?.message || error || "");
  if (/invalid login credentials/i.test(message)) return "Email yoki parol noto'g'ri";
  if (/email not confirmed/i.test(message)) return "Email tasdiqlanmagan — pochtangizni tekshiring";
  if (/missing email or phone/i.test(message)) return "Email manzilini kiriting";
  return message || "Kirishda xatolik yuz berdi";
};

export async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error(authError(error));
  return data?.session || null;
}

export function onAuthChange(callback) {
  const { data } = supabase.auth.onAuthStateChange((event, session) => callback(event, session));
  return () => data?.subscription?.unsubscribe();
}

export async function signInWithPassword(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: String(email || "").trim(),
    password: String(password || ""),
  });
  if (error) throw new Error(authError(error));
  return data?.session || null;
}

export async function signOutCloud() {
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error(authError(error));
}

/* ------------------------------------------------------------------ */
/*  Profil va tumanlar                                                 */
/* ------------------------------------------------------------------ */

export async function fetchProfile(userId) {
  const cols = (await schema()).profiles || [];
  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Profil o'qilmadi: ${error.message}`);

  if (!data) {
    return { id: userId, fullName: "", role: "", districtId: null, missing: true };
  }

  const role = String(data[pick(cols, "profileRole")] || "").toLowerCase();
  const district = data[pick(cols, "profileDistrict")] ?? null;

  return {
    id: data.id || userId,
    fullName: String(data[pick(cols, "profileName")] || "").trim(),
    role,
    districtId: district == null || district === "" ? null : district,
    missing: false,
  };
}

export async function fetchDistricts() {
  const cols = (await schema()).districts || [];
  const { data, error } = await supabase.from("districts").select("*");
  if (error) throw new Error(`Tumanlar o'qilmadi: ${error.message}`);
  const list = (data || [])
    .map((row) => ({
      id: row.id,
      name: String(row[pick(cols, "districtName")] || row.name || "").trim(),
    }))
    .filter((d) => d.id && d.name);
  return list;
}

/* ------------------------------------------------------------------ */
/*  Topshiriqlar                                                       */
/* ------------------------------------------------------------------ */

const parseFiles = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const rowDistricts = (row, cols, districtById) => {
  const names = [];
  const listCol = pick(cols, "districts");
  const raw = row[listCol];
  if (Array.isArray(raw)) {
    names.push(...raw);
  } else if (typeof raw === "string" && raw.trim()) {
    const parsed = parseFiles(raw);
    if (parsed.length) names.push(...parsed);
    else names.push(...raw.split(","));
  }

  const legacyCol = pick(cols, "district");
  if (known(cols, legacyCol) && typeof row[legacyCol] === "string") names.push(row[legacyCol]);

  const idCol = pick(cols, "districtId");
  const districtId = known(cols, idCol) ? row[idCol] : null;
  if (districtId && districtById?.get(districtId)) names.push(districtById.get(districtId));

  return [...new Set(names.map((n) => String(n || "").trim()).filter(Boolean))];
};

const rowToTask = (row, cols, districtById) => ({
  id: row[pick(cols, "id")] ?? row.id,
  title: String(row[pick(cols, "title")] || "").trim(),
  districts: rowDistricts(row, cols, districtById),
  category: row[pick(cols, "category")] || undefined,
  deadline: String(row[pick(cols, "deadline")] || "").slice(0, 10),
  priority: row[pick(cols, "priority")] || undefined,
  status: row[pick(cols, "status")] || undefined,
  nextStep: String(row[pick(cols, "nextStep")] || "").trim(),
  files: parseFiles(row[pick(cols, "files")]),
  createdAt: row[pick(cols, "createdAt")] || undefined,
  updatedAt: row[pick(cols, "updatedAt")] || undefined,
});

const taskToRow = (task, cols, { userId, districtByName } = {}) => {
  const row = {};

  const put = (key, value) => {
    const col = pick(cols, key);
    if (known(cols, col)) row[col] = value;
  };

  put("title", task.title);
  put("category", task.category || null);
  put("deadline", task.deadline || null);
  put("priority", task.priority || null);
  put("status", task.status || null);
  put("nextStep", task.nextStep || "");
  put("updatedAt", task.updatedAt || new Date().toISOString());

  const listCol = pick(cols, "districts");
  if (known(cols, listCol)) row[listCol] = task.districts || [];

  const legacyCol = pick(cols, "district");
  if (known(cols, legacyCol)) row[legacyCol] = task.districts?.[0] || null;

  const idCol = pick(cols, "districtId");
  if (known(cols, idCol)) {
    const name = task.districts?.[0];
    row[idCol] = name && districtByName?.get(name) ? districtByName.get(name) : null;
  }

  if (userId && pick(cols, "owner") && known(cols, pick(cols, "owner"))) {
    row[pick(cols, "owner")] = userId;
  }

  return row;
};

const taskError = (error, action) =>
  new Error(`${action}: ${String(error?.message || error || "noma'lum xatolik")}`);

/* Agar jadvalda kutilmagan ustun bo'lmasa (PGRST204), o'sha ustunni olib tashlab
 * qayta urinamiz — sxema nomlari farq qilsa ham yozuv o'tadi. */
const runWrite = async (operation, payload) => {
  const row = { ...payload };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { data, error } = await operation(row);
    if (!error) return data;
    const missing = /Could not find the '([^']+)' column/.exec(error.message || "");
    if (missing && missing[1] in row) {
      delete row[missing[1]];
      continue;
    }
    throw taskError(error, "Bulutga yozilmadi");
  }
  throw new Error("Bulutga yozilmadi: ustunlar mos kelmadi");
};

let districtsCache = null;

const context = async () => {
  const list = districtsCache || (await fetchDistricts().catch(() => []));
  districtsCache = list;
  const byId = new Map(list.map((d) => [d.id, d.name]));
  const byName = new Map(list.map((d) => [d.name, d.id]));
  return { list, byId, byName };
};

export async function fetchTasks() {
  const table = (await schema()).tasks || [];
  const createdAt = pick(table, "createdAt");
  const orderable = known(table, createdAt);

  let query = supabase.from("tasks").select("*");
  if (orderable) query = query.order(createdAt, { ascending: false });

  const { data, error } = await query;
  if (error) throw new Error(`Topshiriqlar o'qilmadi: ${error.message}`);

  const { byId } = await context();
  const cols = table.length ? table : data?.[0] ? Object.keys(data[0]) : [];
  return (data || []).map((row) => rowToTask(row, cols, byId));
}

export async function createCloudTask(task, userId) {
  const table = (await schema()).tasks || [];
  const cols = table;
  const { byId, byName } = await context();
  const payload = taskToRow(task, cols, { userId, districtByName: byName });
  delete payload[pick(cols, "id")];
  if (known(cols, pick(cols, "createdAt"))) {
    payload[pick(cols, "createdAt")] = task.createdAt || new Date().toISOString();
  }

  const data = await runWrite(
    (row) => supabase.from("tasks").insert(row).select("*"),
    payload
  );
  const row = Array.isArray(data) ? data[0] : data;
  return row ? rowToTask(row, cols, byId) : null;
}

export async function updateCloudTask(task, userId) {
  if (!isUuid(task.id)) throw new Error("Bu topshiriq hali bulutda saqlanmagan");
  const table = (await schema()).tasks || [];
  const cols = table;
  const { byId, byName } = await context();
  const payload = taskToRow(task, cols, { userId, districtByName: byName });
  delete payload[pick(cols, "id")];
  delete payload[pick(cols, "createdAt")];

  const data = await runWrite(
    (row) => supabase.from("tasks").update(row).eq("id", task.id).select("*"),
    payload
  );
  const row = Array.isArray(data) ? data[0] : data;
  return row ? rowToTask(row, cols, byId) : null;
}

export async function deleteCloudTask(id) {
  if (!isUuid(id)) throw new Error("Bu topshiriq bulutda saqlanmagan");
  const { error } = await supabase.from("tasks").delete().eq("id", id);
  if (error) throw taskError(error, "Bulutdan o'chirilmadi");
}

export const isCloudReady = () => Boolean(supabase);
