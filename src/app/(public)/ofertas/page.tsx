import Link from "next/link";
import { publicMediaUrl } from "@/lib/catalog-identity/public";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ofertas comerciais 360 | Kits para empresas" };
const offers = [
  { title: "360 Welcome", intro: "Kits de boas-vindas para novos colaboradores.", refs: ["360-8459FB5E72B6","360-E6EF7944097E","360-E269C862E6F1"] },
  { title: "360 Event", intro: "Conjuntos de escrita para congressos, feiras e eventos.", refs: ["360-84D0A2BCC049","360-8459FB5E72B6","360-3C97219C36F6"] },
  { title: "360 Executive", intro: "Presentes para clientes e parceiros comerciais.", refs: ["360-A85707925990","360-00BE8ABC5091","360-E269C862E6F1"] },
];
export default async function OffersPage() {
  const { data } = await createSupabaseAdminClient().from("admin_commercial_identity_catalog").select("product_id,public_reference,translations").eq("is_active",true).eq("review_status","ready").in("public_reference",offers.flatMap(o=>o.refs));
  return <main className="mx-auto max-w-7xl px-6 py-12 text-neutral-950">
    <h1 className="text-4xl font-semibold">Ofertas comerciais 360</h1>
    <p className="mt-4 max-w-2xl">Escolha uma solução para a sua empresa. Preparamos um orçamento de acordo com a quantidade, personalização e entrega.</p>
    {offers.map(o=><section key={o.title} className="mt-12">
      <h2 className="text-2xl font-semibold">{o.title}</h2><p className="mt-2">{o.intro}</p>
      <div className="mt-5 grid gap-5 md:grid-cols-3">{o.refs.map((ref,index)=>{
        const item=data?.find(x=>x.public_reference===ref);
        if(!item) return null;
        return <article key={ref} className="rounded-2xl border p-5">
          <img src={publicMediaUrl(item.product_id)} alt="" loading="lazy" className="aspect-square w-full object-contain"/>
          <p className="mt-3 text-sm font-semibold text-orange-700">{["Essential","Business","Premium"][index]}</p>
          <h3 className="mt-2 font-semibold">{item.translations?.pt?.name}</h3>
          <Link className="mt-3 block underline" href={"/produto/"+ref.toLowerCase()}>Ver produto</Link>
          <Link className="mt-4 block rounded-xl bg-[#162334] px-4 py-3 text-center font-semibold !text-white hover:bg-[#24364d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff6a00]" href={"/contacto"}><span style={{color:"#ffffff"}}>Pedir orçamento</span></Link>
        </article>;
      })}</div>
    </section>)}
    <p className="mt-8 text-sm">Disponibilidade, personalização e preço final sujeitos a confirmação no orçamento.</p>
  </main>;
}
