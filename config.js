import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabase = url && anonKey ? createClient(url, anonKey) : null;

// STUN-only mode remains fully supported. Allow deployments to supply a
// comma-separated list without requiring TURN credentials or changing the UI.
const configuredStunUrls = String(import.meta.env.VITE_STUN_SERVERS || import.meta.env.VITE_STUN_SERVER || "")
  .split(",")
  .map(value => value.trim())
  .filter(Boolean);

const defaultStunUrls = [
  "stun:stun.cloudflare.com:3478",
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
  "stun:stun2.l.google.com:19302",
  "stun:stun3.l.google.com:19302",
  "stun:global.stun.twilio.com:3478"
];

const stunUrls = [...new Set([
  ...configuredStunUrls,
  ...defaultStunUrls
])];

const turnUrls = String(import.meta.env.VITE_TURN_SERVERS || import.meta.env.VITE_TURN_SERVER || "")
  .split(",")
  .map(value => value.trim())
  .filter(Boolean);

export const ICE_SERVERS = [
  { urls: stunUrls },
  ...turnUrls.map(urls => ({
    urls,
    username: import.meta.env.VITE_TURN_USERNAME || "",
    credential: import.meta.env.VITE_TURN_CREDENTIAL || ""
  }))
];
