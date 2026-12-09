import postgres from "npm:postgres@3.4.7";
import { createNativeOwnerClient } from "./native-adapter.ts";

const target = "https://xyefkykwuppbweabvvmk.supabase.co";
if (Deno.env.get("SUPABASE_URL") !== target) {
  throw new Error("MEMORY_TARGET_DENIED");
}
const url = Deno.env.get("SUPABASE_DB_URL");
if (!url) throw new Error("MEMORY_DATABASE_UNAVAILABLE");
const sql = postgres(url, {
  prepare: false,
  max: 2,
  connect_timeout: 5,
  idle_timeout: 10,
});
export const client = createNativeOwnerClient(sql);
