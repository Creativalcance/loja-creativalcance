import Link from "next/link";
import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
export const dynamic = "force-dynamic";
const scopes = {business:"Vendas, faturação e clientes compradores",leads:"Pedidos de orçamento",carts:"Carrinhos e checkout"} as const;
async function change(form:FormData) {
  "use server";
  const {userId}=await assertAdminAccess("/admin/contadores");
  const scope=String(form.get("scope"));
  const action=String(form.get("operation"));
  if(!Object.hasOwn(scopes,scope)||!["reset","restore"].includes(action)||form.get("confirm")!=="yes") return;
  const db=createSupabaseAdminClient();
  const {error}=await db.rpc("change_admin_counter_reset",{p_scope:scope,p_action:action,p_actor:userId});
  if(error) throw new Error("Não foi possível alterar o contador.");
  revalidatePath("/admin/dashboard"); revalidatePath("/admin/contadores"); redirect("/admin/contadores");
}
export default async function Page(){
 await assertAdminAccess("/admin/contadores");
 const {data,error}=await createSupabaseAdminClient().from("admin_counter_resets").select("scope,reset_at");
 if(error) throw new Error("Não foi possível carregar os contadores.");
 return <main className="mx-auto max-w-5xl p-6"><Link href="/admin">Voltar ao backoffice</Link><h1 className="my-6 text-3xl font-semibold">Gestão de contadores</h1><p>Reinicie os indicadores internos do dashboard sem eliminar encomendas, pagamentos ou histórico.</p>{Object.entries(scopes).map(([scope,label])=><section key={scope} className="my-5 rounded-2xl border p-5"><h2 className="font-semibold">{label}</h2><p className="my-3 text-sm">{data?.find(r=>r.scope===scope)?.reset_at ? "Reiniciado em "+new Date(data.find(r=>r.scope===scope)!.reset_at).toLocaleString("pt-PT",{timeZone:"Europe/Lisbon"}):"Histórico integral"}</p><form action={change} className="flex flex-wrap gap-3"><input type="hidden" name="scope" value={scope}/><label className="w-full"><input type="checkbox" name="confirm" value="yes" required/> Confirmo a alteração dos indicadores</label><button name="operation" value="reset" className="rounded-lg bg-[#162334] px-4 py-3 !text-white">Colocar a zero</button><button name="operation" value="restore" className="rounded-lg border px-4 py-3">Restaurar histórico</button></form></section>)}<p>Os dados externos de marketing mantêm os períodos originais.</p></main>
}
