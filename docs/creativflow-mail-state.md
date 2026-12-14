# Consulta de estado de e-mail para o CreativFLOW

O endpoint `POST /api/integrations/creativflow/mail-state` permite duas consultas limitadas ao Resend: verificar se um endereço tem cancelamento de subscrição registado e consultar o último evento técnico de uma mensagem da 360 Merchandising. Não envia mensagens nem altera contactos.

## Acesso e configuração

O servidor da loja verifica `CREATIVFLOW_MAIL_READER_TOKEN_HASH`, que contém o SHA-256 hexadecimal do token de integração. A comparação usa duas sequências de 32 bytes e `timingSafeEqual`. A autenticação ocorre antes da leitura do corpo ou de qualquer consulta ao fornecedor.

Este token é independente dos tokens de catálogo e envio. O valor completo pertence à configuração privada do gateway CreativFLOW; não deve aparecer no navegador, nos logs ou em URLs. A chave `RESEND_API_KEY` já existente na loja é usada apenas pelo servidor e não é copiada para o CRM.

O corpo tem um limite efetivo de 2048 bytes, mesmo sem `Content-Length`. Só é aceite JSON UTF-8. Campos adicionais, métodos, cabeçalhos, caminhos e URLs fornecidos no corpo são recusados.

## Consultas permitidas

`{action:'suppression',email}` consulta exclusivamente `GET https://api.resend.com/contacts/{email}` e devolve `{unsubscribed:boolean}`. O endereço é validado, normalizado e codificado como um único segmento do caminho. Uma resposta 200 exige um booleano e o endereço correspondente. Um 404 do fornecedor devolve `unsubscribed:false`; isso apenas significa ausência desse registo remoto, não autorização para marketing.

`{action:'delivery',provider_id}` consulta exclusivamente `GET https://api.resend.com/emails/{provider_id}`. O identificador tem de ser um UUID. A resposta só é aceite quando o identificador coincide e o remetente é exatamente `360 Merchandising <info@360-merchandising.com>`. O resultado contém apenas `last_event` e `fetched_at`. Não expõe destinatários, assunto, HTML, texto ou outros metadados. Uma abertura continua a ser um evento técnico, sem comprovar leitura humana.

As duas operações usam o host fixo do Resend, método GET, limite de oito segundos, `redirect:error` e `cache:no-store`. A resposta do fornecedor também tem tamanho limitado. O proxy nunca aceita um destino arbitrário nem encaminha cookies ou cabeçalhos do cliente.

## Erros

Credencial de integração inválida devolve 401. Configuração ausente devolve 503. Corpo excessivo devolve 413; tipo de conteúdo incorreto, 415; JSON ou campos inválidos, 400. Uma mensagem de outro remetente devolve 403.

Falhas de rede, tempo esgotado, respostas malformadas, restrições de API, limites do fornecedor e erros do Resend devolvem 503 sem um resultado permissivo. Mensagens de erro e logs não incluem o corpo recebido, endereços, credenciais ou exceções do fornecedor.

Todas as respostas impedem cache no navegador e nas CDNs. O endpoint não publica cabeçalhos CORS para disponibilizar a capacidade a páginas externas.

## Validação

`node --test tests/creativflow-mail-state.test.mjs` passou 24 testes. Estes usam o Route Handler real com transporte sintético: autenticação antecipada, comparação de tamanho fixo, limite em bytes, validação de destinatários e IDs, separação das capacidades, lista de campos devolvidos, âmbito do remetente, proibição de redirecionamentos e falha fechada perante erros.

O ESLint dos ficheiros novos e `tsc --noEmit --pretty false` passaram. Estes ensaios não contactam o Resend nem enviam e-mails. A configuração real e o acesso de leitura da chave da loja precisam de uma verificação separada após a publicação.

As formas dos endpoints e os campos de resposta foram conferidos na documentação oficial do Resend:

- [Retrieve Contact](https://resend.com/docs/api-reference/contacts/get-contact)
- [Retrieve Sent Email](https://resend.com/docs/api-reference/emails/retrieve-email)
- [Eventos de e-mail](https://resend.com/docs/dashboard/emails/manage-emails)
