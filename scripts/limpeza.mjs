// Apaga de vez as fotos vencidas (arquivo + registro no banco).
// Roda no GitHub Actions de hora em hora; também mantém o projeto
// Supabase ativo, evitando a pausa por inatividade do plano gratuito.
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
  console.error("Faltam os secrets SUPABASE_URL e/ou SUPABASE_SECRET_KEY no GitHub.");
  process.exit(1);
}

const sb = createClient(url, key, { auth: { persistSession: false } });

const { data, error } = await sb
  .from("photos")
  .select("id,path")
  .lt("expires_at", new Date().toISOString());
if (error) throw error;

if (data.length) {
  const files = await sb.storage.from("photos").remove(data.map((p) => p.path));
  if (files.error) throw files.error;
  const rows = await sb.from("photos").delete().in("id", data.map((p) => p.id));
  if (rows.error) throw rows.error;
}
console.log(`${data.length} foto(s) expirada(s) removida(s).`);
