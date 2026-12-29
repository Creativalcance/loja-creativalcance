# Orçamentos da 360 Merchandising

O módulo fica em `/admin/orcamentos`, acessível pelo backoffice. Os pedidos recebidos no site continuam em `/admin/pedidos-de-orcamento`; a ficha de um pedido permite preparar um orçamento com os dados do cliente e dos artigos.

## Utilização

1. Abrir **Orçamentos** e escolher **Novo orçamento**.
2. Selecionar um cliente registado ou preencher os dados de um cliente livre.
3. Adicionar artigos do catálogo, escolhendo a variante e a quantidade, ou criar artigos e serviços manuais. O preço sugerido do catálogo é o preço de venda do escalão em vigor. Pode ser alterado para a proposta.
4. Preencher as quantidades, preços, descontos e taxas de IVA. O preço unitário pode ser introduzido com IVA ou sem IVA. Indicar o motivo quando se aplicar IVA a 0%.
5. Rever os portes, a validade, as condições de pagamento, a entrega e a personalização. As notas internas não aparecem no PDF.
6. Guardar o orçamento ou guardar e exportar o PDF. O documento inclui sempre a nota de propriedade e de faturação da CriativAlcance.

Os estados são **Rascunho**, **Enviado**, **Aceite**, **Recusado** e **Cancelado**. Um orçamento enviado cuja validade terminou aparece como expirado. Marcar um orçamento como enviado regista o estado; não envia um e-mail. A aceitação não cria uma encomenda nem uma fatura.

A duplicação cria um novo documento e um novo número. Arquivar retira o documento da lista corrente, mantendo o acesso ao histórico e aos PDFs. O arquivo pode ser revertido.

## Fotografias dos artigos

Ao adicionar um artigo do catálogo, o editor tenta guardar uma miniatura da variante escolhida. As fotografias de outra cor e os exemplos de personalização do fornecedor não são usados automaticamente. Se não existir fotografia da cor escolhida, pode selecionar uma fotografia geral ou carregar outra imagem.

Cada linha permite escolher, substituir ou remover a miniatura. Também pode carregar uma fotografia para um artigo manual. São aceites ficheiros JPG, PNG e WebP estáticos até 4 MB e 25 megapíxeis. A opção «Simulação de personalização» identifica um mockup no editor e no PDF; não aplica logótipos automaticamente.

A imagem mantém a proporção original no PDF. As miniaturas são cópias imutáveis: substituir uma fotografia só afeta a nova versão do orçamento, e remover a imagem de uma linha não apaga a imagem usada no histórico. Um artigo sem fotografia continua a poder ser guardado e exportado.

## Valores e versões

Todos os valores são em euros. Os preços unitários admitem seis casas decimais, as quantidades três e as percentagens duas. Os totais são guardados em cêntimos, com arredondamento comercial por linha. Quando o preço é introduzido com IVA, o cálculo extrai o imposto desse valor e preserva o total bruto da linha. O desconto global distribui-se pelos valores líquidos dos artigos e não incide sobre os portes. Os cêntimos de arredondamento desse desconto são distribuídos de forma determinística.

O IVA aparece discriminado por taxa. A seleção da taxa e a fundamentação de uma taxa de 0% são responsabilidade do administrador; o módulo não determina automaticamente o enquadramento fiscal do cliente.

Cada gravação cria uma revisão com os dados comerciais e os totais dessa altura. Uma alteração posterior do catálogo ou da ficha de cliente não altera esses dados. O PDF pode ser exportado para a revisão atual ou para uma revisão anterior. A gravação recusa uma revisão desatualizada, para evitar a substituição silenciosa de alterações feitas por outro administrador.

## Implementação

- As páginas e todas as ações validam a sessão e o perfil de administrador ativo.
- As tabelas `admin_quotes`, `admin_quote_versions` e o contador anual são próprias do módulo. As tabelas existentes de pedidos, encomendas e catálogo mantêm o seu funcionamento.
- As escritas são transacionais e passam por uma função acessível apenas ao servidor. O número segue a série anual `ORC-AAAA-000001` e é atribuído atomicamente.
- O servidor valida os campos e recalcula os totais. Os totais ou a identidade do administrador enviados pelo browser não são aceites como autoridade.
- A consulta de artigos apresenta as referências comerciais da 360. Os custos internos do fornecedor não são usados como preços de venda.
- O PDF é gerado no servidor com os tipos de letra e o logótipo incluídos na publicação. A resposta é privada e não pode ser colocada em cache pública.
- `admin_quote_images` guarda apenas JPEGs normalizados, até 500 px e 32 KiB por imagem, com deduplicação por conteúdo. Os originais não são conservados. A tabela é privada, com RLS, acesso apenas do servidor e bloqueio de alterações e eliminações. As imagens ficam fora do JSON de cada versão; a linha guarda o UUID, o texto alternativo e a indicação de simulação.
- Os endpoints de imagem validam o administrador antes de ler dados ou processar ficheiros. O upload valida a origem e os bytes efetivos do pedido. A seleção de catálogo aceita apenas fotografias do artigo/variante em fontes HTTPS permitidas, sem seguir redirecionamentos.

O documento é um orçamento comercial e não constitui fatura. A nota obrigatória é: «A 360 Merchandising é uma loja propriedade da CriativAlcance, Unip. Lda. As faturas são emitidas pela CriativAlcance, Unip. Lda.»

Limites operacionais: 100 artigos por orçamento, total até 1 000 000 000 €, preços unitários até 1 000 000 € e quantidades até 1 000 000. A pesquisa e a lista têm limites e paginação; o histórico preserva todas as revisões.

## Verificação

Os testes `tests/admin-quotes-money.test.mjs` cobrem os cálculos, os arredondamentos, as taxas mistas e a validação. Os testes de PDF cobrem a exportação e a paginação. O teste SQL transacional verifica a numeração, as revisões e as permissões e termina com `ROLLBACK`.
