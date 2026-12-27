import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabase = url && anonKey ? createClient(url, anonKey) : null;

const turnUrls = String(import.meta.env.VITE_TURN_SERVERS || import.meta.env.VITE_TURN_SERVER || "")
  .split(",")
  .map(value => value.trim())
  .filter(Boolean);

export const ICE_SERVERS = [
  {
    urls: [
      import.meta.env.VITE_STUN_SERVER || "stun:stun.cloudflare.com:3478",
      "stun:stun.l.google.com:19302",
      "stun:stun1.l.google.com:19302"
    ]
  },
  ...turnUrls.map(urls => ({
    urls,
    username: import.meta.env.VITE_TURN_USERNAME || "",
    credential: import.meta.env.VITE_TURN_CREDENTIAL || ""
  }))
];
