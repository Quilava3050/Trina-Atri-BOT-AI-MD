import axios from "axios";

const TABLE_URL = "/rest/v1/gallery_layout_editors";
const DEFAULT_SUPABASE_URL = "https://ihgowrnjzgxpogwmqzip.supabase.co";

const getConfig = () => {
  const url = String(
    process.env.MEMORIES_SUPABASE_URL ||
    global.memoriesSupabaseUrl ||
    DEFAULT_SUPABASE_URL
  ).trim().replace(/\/+$/, "");
  const serviceRoleKey = String(
    process.env.MEMORIES_SUPABASE_SERVICE_ROLE_KEY ||
    global.memoriesSupabaseServiceRoleKey ||
    ""
  ).trim();

  if (!/^https:\/\/[a-z0-9.-]+$/i.test(url)) {
    throw new Error("MEMORIES_SUPABASE_URL tidak valid.");
  }
  if (!serviceRoleKey) {
    throw new Error(
      "Kunci admin Supabase belum dikonfigurasi. Atur MEMORIES_SUPABASE_SERVICE_ROLE_KEY di environment bot."
    );
  }

  return {
    url,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`
    }
  };
};

const request = async (method, options = {}) => {
  const config = getConfig();
  try {
    const response = await axios({
      method,
      url: `${config.url}${TABLE_URL}`,
      headers: {
        ...config.headers,
        ...(options.headers || {})
      },
      params: options.params,
      data: options.data,
      timeout: 15_000
    });
    return response.data;
  } catch (error) {
    const detail = error.response?.data?.message ||
      error.response?.data?.details ||
      error.response?.data?.hint ||
      error.message;
    throw new Error(`Supabase gagal: ${String(detail).slice(0, 240)}`);
  }
};

export const addGalleryLayoutEditor = async email => {
  const rows = await request("post", {
    params: { on_conflict: "email" },
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    data: [{ email }]
  });
  return Array.isArray(rows) && rows.some(row => row.email === email);
};

export const removeGalleryLayoutEditor = async email => {
  const rows = await request("delete", {
    params: { email: `eq.${email}`, select: "email" },
    headers: { Prefer: "return=representation" }
  });
  return Array.isArray(rows) && rows.some(row => row.email === email);
};

export const listGalleryLayoutEditors = async () => {
  const rows = await request("get", {
    params: { select: "email", order: "email.asc", limit: 200 }
  });
  if (!Array.isArray(rows) || rows.some(row => typeof row.email !== "string")) {
    throw new Error("Respons daftar editor Supabase tidak valid.");
  }
  return rows.map(row => row.email);
};
