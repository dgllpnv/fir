# Gate LGPD: MedX por grupo (spec `medx-o-que-e-desta-clinica.md`)

**Revisor:** `especialista-lgpd-saude` · 2026-11-24 · revisão do spec, antes do código.
**Lido na fonte:** o spec; `integracao-medx.md` (A.0, A.3, A.4, B.0, B.6, B.7, B.12, E.6); parecer `integracao-medx-gate-lgpd.md` (B1, B2, B3, B4, B5, A1, A4, A7); `docs/compliance/retencao.md` (seção "Agenda do sistema da clínica e integração com o MedX"); ADR 0011, 0013, 0017, 2026-11-10-clinica-em-varios-grupos, 2026-11-17-chave-do-medx-como-a-clinica-tem, 2026-11-24-unidades-do-medx-com-documentos-diferentes; migrations 0092 e 0093; `apps/api/src/integracoes/cofre-de-integracoes.ts` (linhas 122 e 154).
**Fora deste parecer:** P-2, P-3 e o DPA, que o dono resolveu por fora.

## Veredito

**O spec está reprovado como está, com 7 bloqueios.** Todos se corrigem no texto do spec, e nenhum muda o fluxo aprovado no protótipo.

O rumo está certo, e é uma melhora de LGPD em relação a hoje: o filtro é aplicado **na origem** (`SetorId`, `ProfissionalId`, `UnidadeId`) e não depois de ler a conta inteira. Isso substitui a trava da A.3 ("mais de uma unidade não liga"), que a ADR de 24/11 já tinha tirado sem pôr nada no lugar. Desde 24/11, uma conta com 33 unidades pode ligar e ler a agenda inteira. Este spec fecha esse buraco.

Os bloqueios estão em três pontos:

1. O spec usa o **grupo** como prova de que a chave pode ser usada em outra clínica. A ADR 0017 diz por escrito que o grupo não prova isso.
2. O filtro tem **um vazamento**, no modo profissionais, e **uma contradição** com a arquitetura: "listas só em memória" não se sustenta quando o teste roda no worker.
3. O spec não diz o que acontece com o dado já lido quando a **conta**, o **filtro** ou o **grupo** mudam. Um desses casos liga a consulta de uma pessoa ao cadastro de outra.

## Quem é o controlador

O spec parte de duas premissas: a chave é do parceiro, e as clínicas do FIR são "do grupo dele". Isso dá dois casos, e o FIR não sabe dizer em qual está.

| Caso | Controlador do que o FIR lê para a clínica X | Quem precisa autorizar |
|---|---|---|
| As clínicas do grupo são do mesmo titular (mesma pessoa jurídica, ou o parceiro como dono das unidades) | O titular, que é a mesma controladora em todas | O titular, uma vez, citando cada clínica e unidade |
| As clínicas são pessoas jurídicas distintas que dividem a conta do MedX do parceiro. É o que sugerem as 33 unidades com documentos diferentes da ADR de 24/11 | Cada clínica, pelo dado dos próprios pacientes. O parceiro é quem controla o acesso à conta onde esse dado está | **Os dois**: a clínica, pelo dado dela, e o titular da conta, pelo uso da chave dele |

Nos dois casos, a FIR continua **operadora**, e o MedX continua outro operador. O que muda em relação ao spec original é quem instrui: a chave deixou de ser "da clínica" e passou a ser **de um terceiro que alcança várias controladoras**.

A ADR 0017 §1 diz: "`Grupo` NÃO implica mesma controladora [...] nenhum agregado que dependa de 'mesma controladora' pode assumir essa premissa a partir da existência de `grupo_id`." Grupo é uma lente comercial, montada pelo Operador sem checar titularidade. Por isso a regra R1 pode **restringir** com base no grupo ("fora do grupo, recusa"), mas não pode **autorizar** com base nele.

**Resposta à pergunta do foco:** o termo A.0, como está escrito, **não cobre** a chave do parceiro usada em várias clínicas. Ele foi escrito para uma chave da própria clínica, de um "usuário dedicado" (B5). A ADR de 17/11 tirou o usuário dedicado, e o termo continuou com o mesmo texto.

---

## Bloqueios

### LG-1: a chave do parceiro numa segunda clínica exige autorização do titular da conta, não só o grupo. BLOQUEIA ligar a segunda clínica

**Problema.** O R1 aceita a mesma chave em qualquer clínica do mesmo grupo de parceiro, e a mensagem diz "Tudo certo". O grupo é montado pelo Operador sem checar titularidade (ADR 0017). Num grupo que junta clínicas de donos diferentes, o FIR passa a ler, para a clínica B, dado guardado numa conta cujo titular não instruiu nada sobre a clínica B. Isso é tratamento sem instrução (art. 39). Além disso, o termo A.0 de cada clínica fala em "usuário dedicado" e não cita setor, profissional nem unidade.

**Correção no texto do spec.**

- **R1**, depois do primeiro item, acrescentar: *"O grupo restringe e não autoriza (ADR 0017). Aceitar a mesma impressão numa segunda clínica do grupo só **guarda** a chave. **Ligar** exige o termo A.0 dessa clínica com os campos novos abaixo. A mensagem passa a ser: 'Esta chave já é usada em Clínica X, do mesmo grupo. Para ligar aqui, registre a autorização do titular da conta do MedX.'"*
- Nova seção **"Termo (altera A.0)"**. O termo de cada clínica passa a registrar:
  - (a) o **titular da conta do MedX**: nome de quem responde pela conta, sem documento;
  - (b) quem assinou **pelo titular**, e quem assinou **pela clínica** quando não é a mesma pessoa;
  - (c) uma declaração de que o titular autoriza o uso da chave **nesta clínica**, restrito à unidade e ao setor ou profissionais escolhidos (R2 e R3);
  - (d) a versão do termo;
  - (e) **(desde 2026-12-03)** que, para sugerir o setor certo, a FIR conta quantas consultas cada setor da conta tem nos 14 dias seguintes, guardando só a quantidade. Texto proposto: *"Para sugerir o setor correto da agenda, a FIR pode contar quantas consultas cada setor da conta tem nos próximos 14 dias. Somente a quantidade é registrada; nenhum dado de paciente dos setores não escolhidos é armazenado."* (ADR `2026-12-03-contar-consultas-por-setor-no-teste`).
  "Ligar agenda" e "Ligar faturamento" ficam desabilitados sem (a) a (c). A checagem da migration 0092 (`termo_assinado_em IS NOT NULL`) se estende a esses campos.
- **R2**, no item "Trocar de clínica do MedX", acrescentar: *"Trocar a unidade, o setor ou os profissionais registra na trilha a confirmação do titular (data e quem confirmou). Sem ela, a troca não é gravada."*
- **A.0**: o item "como revogar" ganha o caso da chave compartilhada (ver R-3).

### LG-2: a lista branca B.0 proíbe usar `setor` e `profissional`, e este spec precisa usá-los. BLOQUEIA

**Problema.** A B.0 do spec de origem diz: "Nunca guarda, usa nem repassa: `descricao`, `setor`, `profissional`…". O R3 diz: "Se a confirmação por id devolver um agendamento de fora do filtro, o FIR ignora". Para saber que o agendamento está fora do filtro, a leitura precisa ler `setor.id` ou `profissional.id`. Do jeito que está, ou o código viola a B.0, ou não cumpre o R3. E quem implementar vai ficar tentado a passar o objeto `setor` inteiro, com o nome, pelo schema. Nome de setor ou de profissional ligado a um agendamento é dado de saúde por inferência ("Psiquiatria", "Dr. Fulano, oncologista"), como diz o B2 do parecer de origem.

**Correção no texto do spec.** Nova regra **R3.1, "Altera B.0"**:
- *"Lê em memória e descarta: `setor.id` e `profissional.id`, só para conferir o filtro. O schema Zod da borda aceita do `setor` e do `profissional` **só o `id`** (`strip` no resto). O nome nunca passa pelo schema do agendamento. Os ids não são persistidos, não vão para o payload do job nem para o log."*
- *"Agendamento fora do filtro, venha da lista ou da confirmação por id, conta em `ignorados.foraDoFiltro` no registro do ciclo (B.12), sem id. Ele não cria cartão, não reagenda, não desmarca e não chama `/contatos`."*
- Teste no leitor com transporte falso: um agendamento com `setor.nome` e `profissional.nome` preenchidos não deixa nenhum dos dois em memória persistida, em log nem no cartão.

### LG-3: o modo profissionais lê a agenda de outra clínica. BLOQUEIA

**Problema.** A exclusividade do R3 usa dois espaços de nomes separados: `(impressão, 'setor', id)` e `(impressão, 'profissional', id)`. Eles não colidem. Um exemplo: a Clínica A usa o modo setor, com o setor "Unidade Centro". A Clínica B usa o modo profissionais e marca a Dra. Y, que também atende na Unidade Centro. A chamada `ProfissionalId=Y` traz para B os pacientes da Dra. Y **na Unidade Centro**. São pacientes de A, que talvez seja outra controladora. A também cria cartão para eles. O resultado é o mesmo agendamento como cartão em duas clínicas, com nome e telefone do paciente de A gravados em B. O spec reconhece que "um médico que atende em duas clínicas não cabe neste modo", mas nada no sistema impede essa configuração. O caso mais provável nem é esse: é a Dra. Y atender também numa unidade da conta que não está em nenhuma clínica do FIR. Aí o vazamento acontece sem conflito nenhum para avisar.

**Correção no texto do spec.** Substituir o segundo item do **R3** por:
- *"**Profissionais:** a escolha é de pares (profissional, setor), ou de profissionais mais a lista de setores desta clínica. A chamada leva `ProfissionalId` e, se a API aceitar os dois juntos, `SetorId`. Se não aceitar, o leitor descarta em memória todo agendamento cujo `setor.id` não esteja na lista (conta em `ignorados.foraDoFiltro`, LG-2)."*
- *"Um setor escolhido por outra clínica do grupo, em qualquer modo, nunca entra na lista desta clínica. A exclusividade de setor vale para os dois modos."*
- *"Se a API não aceitar os dois filtros juntos e o agendamento não trouxer `setor.id`, o modo profissionais fica fora desta entrega."* Acrescentar isso à Q3.
- Teste e2e: Clínica A no modo setor e Clínica B no modo profissionais, com um profissional que atende nas duas. Nenhum agendamento do setor de A vira cartão em B.

### LG-4: "as listas ficam só em memória" contradiz a arquitetura do teste. BLOQUEIA

**Problema.** A A.4 do spec de origem diz que o teste de conexão roda **no worker**, grava o resultado no banco, e a tela consulta esse resultado: a API não tem saída para a internet. Portanto a lista completa de unidades, setores e profissionais da conta precisa atravessar do worker para a tela, pelo banco ou pelo Redis. Não existe "só em memória, para a tela". Numa conta como a da ADR de 24/11, essa lista tem 33 unidades, e talvez dezenas de nomes de profissionais de clínicas que não são clientes do FIR. Ela fica gravada em algum lugar sem prazo, e o caminho mais fácil para o implementador é o valor de retorno do job no Redis, que contraria a A2 e a E.3 do spec de origem.

**Correção no texto do spec.** Substituir a frase "As listas completas ficam só em memória, para a tela" por:
- *"O worker grava as listas numa tabela própria (`catalogo_do_teste`, com `clinica_id`, RLS e GRANT só ao papel do worker e à rota do superadmin), **nunca** no retorno do job nem no Redis. Cada item tem só: unidade (id, nome, cidade); setor (id, nome); profissional (id, nome). Nada de documento, e-mail, telefone ou especialidade (`strip` no schema)."*
- *"A lista é apagada quando a escolha é gravada, no teste seguinte (sobrescreve) ou **24 horas** depois do teste, o que vier primeiro."*
- *"A lista nunca vai para a trilha (denylist) nem para o log."*
- O modo profissionais só lê `/financas/profissionais` quando esse modo é escolhido. O spec já diz isso na tabela; repetir no T3 como critério testado.

### LG-5: campos e classes novos sem prazo de retenção, e saída do grupo sem efeito sobre o que já foi lido. BLOQUEIA (veto: campo pessoal sem prazo)

**Problema.** O G-2 diz "mesma retenção da integração", e isso não é uma linha de `retencao.md`. O spec cria vários dados novos. Os nomes de profissional e de setor são pessoais: o nome de um médico, e às vezes o setor também tem nome de médico. A razão social de unidade de pessoa física também é o nome de uma pessoa. Sobre a saída do grupo, o R1 só diz "desliga e pede a chave". Ele não diz o que acontece com a escolha exclusiva, com os vínculos `pacientes_externos` nem com o ciclo que já está na fila.

**Correção no texto do spec.**

Nova seção **"Retenção (altera E.6)"**. O T1 só fecha com estas linhas em `retencao.md`, no mesmo PR:

| Dado | Finalidade | Base legal | Prazo | Ação no fim |
|---|---|---|---|---|
| Unidade escolhida: id, nome, cidade | Filtrar o faturamento (R4) e mostrar a escolha | Art. 7º, V | Até a troca, o desligamento ou a saída do grupo | Apagar e liberar a exclusividade |
| Modo e setor escolhido: id, nome | Filtrar a agenda (R3) | Art. 7º, V | Igual | Igual |
| Profissionais marcados: id, nome | Filtrar a agenda no modo profissionais | Art. 7º, V (titular: o profissional) | Igual | Igual |
| `catalogo_do_teste` (LG-4) | Montar a tela de escolha | Art. 7º, V | 24 h, ou até a escolha ou o próximo teste | Apagar, por job ou na própria gravação |
| Trilha das escolhas (de → para, com o nome) | Provar o que a clínica autorizou ler e quando (LG-1, LG-7) | Art. 7º, II e V | Igual ao termo: contrato mais 5 anos | Manter (é prova) |

No **R1**, substituir "a integração dessa clínica se desliga e pede a chave de novo" por:
- *"Ao sair do grupo do parceiro, na mesma transação que grava o `ate` da participação: o segredo e a impressão viram `NULL` (A.7), a escolha (unidade, setor, profissionais) é apagada e a exclusividade é liberada. O relógio de '+90 dias' de `pacientes_externos` começa a correr."*
- *"O worker confere a participação ativa **a cada ciclo**, antes de abrir a chave, e falha fechado se ela não existir."*
- *"Cartões e pacientes já criados ficam com a clínica, que é a controladora deles, e seguem a retenção do cadastro do paciente. Nada é apagado nem copiado para outra clínica."*

### LG-6: trocar de conta do MedX liga a consulta de uma pessoa ao cadastro de outra. BLOQUEIA

**Problema.** O HMAC dos ids é calculado sobre `${clinicaId}:${provedor}:${tipo}:${id}` (`cofre-de-integracoes.ts:154`). A conta do MedX não entra no cálculo. Os ids do MedX são locais de cada conta: o paciente 123 da conta A e o paciente 123 da conta B dão **o mesmo HMAC** na mesma clínica. Este spec torna a troca de conta um fluxo desenhado: a clínica sai do grupo e cola a própria chave. Quando isso acontece:
- `pacientes_externos` liga a consulta da pessoa B ao cadastro da pessoa A. O cartão da jornada de B nasce no nome e no telefone de A, que é dado de saúde de A exposto na ficha de B. A confirmação sai para o telefone errado.
- A supressão de quem pediu para sair na conta A **bloqueia** uma pessoa sem relação nenhuma na conta B.
- `compromissos_externos`: o agendamento 555 da conta B casa com o 555 da conta A, e o cartão de A é **reagendado** com a data de B.

É uma falha de exatidão (art. 6º, V) sobre dado sensível, e não aparece como erro em lugar nenhum.

**Correção no texto do spec.** Nova regra **R1.1, "A conta faz parte da identidade do id"**:
- *"Toda linha de `pacientes_externos` e `compromissos_externos` vindas do MedX passa a carregar a **geração da conta**: um número que só sobe e muda sempre que o `conta_externa_id` da integração muda, inclusive ao recolar a chave depois de sair do grupo. A conciliação e a confirmação por id só casam dentro da mesma geração."*
- *"Ao mudar de geração, os vínculos `pacientes_externos` da geração anterior são apagados. Eles não servem à conta nova e só podem causar casamento errado. A **supressão** de quem pediu para sair fica, e a conta nova a consulta pelo caminho de telefone e nome (B.7), não pelo id."*
- *"As linhas de `compromissos_externos` da geração anterior ficam (são a prova de não recriar o cartão), mas não casam com nenhum id da conta nova."*
- Se a conta do MedX tiver identificador próprio, distinto do usuário (a conferir no OpenAPI), ele entra na entrada do HMAC no lugar da geração.
- Teste e2e: conta A com o paciente 123 vinculado e uma supressão; troca para a conta B com outro paciente 123. Resultado esperado: o cadastro de A não recebe cartão, e B não é suprimido pelo id.

### LG-7: sem registro de qual filtro trouxe cada cartão, um filtro errado não tem como ser desfeito. BLOQUEIA (veto: torna a eliminação impossível de implementar)

**Problema.** A sugestão de setor compara nomes, e "Centro" casa com "Centro Cirúrgico". A Marília confirma, mas pode confirmar errado. Pelo R3, se o setor muda, os cartões "ficam como estão". Se o setor estava errado, a clínica fica com nome, telefone e consulta de pacientes de **outra** unidade, que talvez seja outra controladora. Hoje nada permite dizer **quais** cartões vieram daquela escolha, nem para a clínica revisar nem para atender um pedido de eliminação da outra controladora. O registro do ciclo (B.12) também não diz qual filtro estava em uso, e por isso não responde "o que o operador leu do meu sistema".

**Correção no texto do spec.** No **R3**, acrescentar:
- *"Cada escolha de filtro tem um id (`escolha_id`), que é a linha da trilha. `compromissos_externos` grava o `escolha_id` que trouxe o agendamento, e não grava o setor nem o profissional: o setor e o profissional de um agendamento continuam proibidos pela B.0. O registro do ciclo (B.12) também grava o `escolha_id`."*
- *"Na troca de filtro, o painel mostra quantos cartões abertos vieram da escolha anterior. O Operador pode marcar essa escolha como 'errada', e aí os cartões **abertos** dela vão para uma lista de revisão da clínica (regra 27: nada some sozinho). A decisão de excluir ou manter é da clínica."*

---

## Recomendações (não bloqueiam)

**R-1. Alertas novos ao operador (A7 do parecer de origem).** São eles que tornam um incidente detectável:
- `ignorados.foraDoFiltro` acima de zero num ciclo, porque indica filtro mal montado ou mudança no MedX;
- a mesma impressão guardada numa clínica nova;
- troca de unidade, setor ou profissionais;
- mudança de geração da conta (LG-6).

**R-2. Calibração por `financas/resumo` (R4, Q2).** Ela lê o total de **todas** as unidades da conta, inclusive as de pessoa física (o faturamento de um médico com nome é dado pessoal dele). Use o resultado em memória e grave só a fração sem unidade, nunca o total por unidade.

**R-3. Revogar com chave compartilhada.** O aviso da A.7 ("revogue também o token no MedX") desliga as outras clínicas do grupo. Com a impressão em mais de uma clínica, a tela diz: "Esta chave também é usada em Clínica X e Clínica Y. Revogar no MedX desliga as três. Remover aqui desliga só esta." O termo (LG-1) diz o mesmo.

**R-4. Lista de unidades.** Mostre a razão social só quando o nome da unidade não bastar para distinguir. Quando a razão social for de pessoa física, ela é o nome de alguém.

**R-5. Mensagens.** "Já é da Clínica X (mesmo grupo)" e "Esta chave já é usada em Clínica X" só aparecem para o Operador. Confirme no T4 que nenhuma rota de clínica ou do portal devolve essas mensagens: a ADR 2026-11-10 diz que o grupo A não sabe que a clínica está no B, e a clínica não vê as outras clínicas.

**R-6. Documentação.** O spec deve citar a ADR 0017 no R1. O `CONTEXT.md` deve ganhar "Unidade do MedX" e "Setor da agenda" e registrar que **Grupo não é sinônimo de mesma controladora**, como a ADR 0017 já pedia.

**R-7. Transição R5.** Escolher sozinho quando há 1 unidade e 1 setor é aceitável. Registre na trilha que a escolha foi automática, com o `escolha_id` (LG-7), e exija o termo com os campos do LG-1 antes de religar.

## O que está bem

- O filtro fica na origem, e o FIR não lê a conta para filtrar depois. É a minimização certa e a mais barata.
- O documento (CNPJ ou CPF) nunca é gravado nem exibido.
- O teste de conexão continua sem ler agendamento nem contato (A4).
- Um lançamento sem unidade não entra em clínica nenhuma.
- A mensagem de recusa não revela clínica de outro grupo.
- "Sair do filtro não é sumir" protege a regra 27.

---

## Conferência da v2 (2026-11-24)

**Lido na fonte:** a v2 do spec; `cofre-de-integracoes.ts:154`; a migration 0093 (`pacientes_externos`); `sincronizacao.ts` (`vincularPaciente` e `porTelefoneOuNome`, linhas 508–564); `docs/dividas.md` (D-L1 a D-L5).

*A conferência abaixo foi feita sobre a v2. O resultado depois das correções está em "Veredito final", no fim desta seção.*

**Veredito sobre a v2: ainda não passava, com 2 bloqueios.**
- **LG-6 está só parcialmente resolvido.** A geração do jeito que foi escrita ainda colide.
- **LG-8 é um bloqueio novo, criado pela R8.**

Os outros cinco estão resolvidos. Três deles têm um ajuste pequeno de texto, que não bloqueia.

### Bloqueio a bloqueio

| | Resolvido? | O que falta |
|---|---|---|
| **LG-1** termo e titular | **Sim** (R7, passo 3 do fluxo, R2 "admissível não é autorizado") | Ajuste de texto, não bloqueia. A R7 diz que registrar o termo "é a confirmação [...] de que a clínica é do mesmo titular". Isso reintroduz a premissa que a ADR 0017 proíbe: a clínica pode ser outra controladora que só usa a conta do titular. Trocar por: *"é a confirmação explícita do Operador de que o titular da conta autorizou o uso nesta clínica e de que a clínica, quando é outra pessoa, também assinou"*. O título do spec ("várias clínicas do mesmo titular") também deve dizer "uma conta do MedX de um titular, usada em várias clínicas" |
| **LG-2** B.0, `setor` e `profissional` | **Sim** (R5: só o `id`, `strip`, em memória; um item fora do filtro aborta a rodada, o que é mais forte que o que pedi) | Ajuste, não bloqueia. Acrescentar o teste do leitor: um agendamento com `setor.nome` e `profissional.nome` preenchidos não deixa nenhum dos dois no cartão, no log nem no payload |
| **LG-3** modo profissionais | **Sim, porque o modo saiu.** O spec ficou coerente: fluxo, fora de escopo, R10 sem linha de profissional, testes sem os de profissionais | — |
| **LG-4** listas do teste | **Sim** (R9: tabela própria, RLS, sem `fir_app`, sem Redis nem retorno do job, denylist, `strip`, campos proibidos, 24 h) | Ajuste, não bloqueia, mas é condição do T1. A R9 não diz **quem** apaga em 24 h, e a D-L4 e a D-L5 mostram que prazo sem mecanismo não corre. Escrever: *"o worker apaga `catalogo_do_teste` com mais de 24 h no início de todo teste e de toda rodada, e as rotas do painel só leem linhas com menos de 24 h"* |
| **LG-5** retenção e saída do grupo | **Sim** (R10, mais a R3 na mesma transação e a leitura falha fechada) | Dois ajustes, que não bloqueiam. (a) A saída do grupo passa a ser o **gatilho previsível** da D-L4: o relógio de +90 dias "começa a correr", mas nenhum job apaga. O T1 deve citar a D-L4 e o gatilho dela, ou fazer o job, e o mesmo vale para os 90 dias de `contas_do_medx`. (b) A R6 guarda para sempre as linhas de faturamento de unidade não escolhida e as da unidade `0`, e nenhuma leitura as usa. Elas não são dado pessoal (N1), mas precisam aparecer em `retencao.md` sob a linha "integração ligada + 2 anos". Recomendo 90 dias para unidade não escolhida |
| **LG-6** HMAC sem a conta | **Não** | Ver LG-6 abaixo |
| **LG-7** proveniência do filtro | **Sim** (R5: `escolha_id` em `compromissos_externos` e no ciclo, nunca o setor; escolha "errada" manda para revisão; e `fora_do_filtro_em` com a proposta à recepção) | — |
| Recomendações R-2 a R-7 | Incorporadas | — |
| Recomendação R-1, alertas | **Não incorporada** (só o alerta "Conta do MedX ambígua") | Não bloqueia. Acrescentar à A.11: a rodada abortada por item fora do filtro (R5/R6), a "Trocar a chave da conta", a troca de unidade ou setor e a mudança de geração |

### LG-6 (continua): a geração colide entre linhas de `contas_do_medx`. BLOQUEIA

A R8 põe `geracao` **dentro** de `contas_do_medx` e diz que, ao passar a outra conta, a integração "aponta para outra linha de `contas_do_medx`, ou para uma geração nova". Duas linhas diferentes podem ter, as duas, `geracao = 1`. A clínica que sai da conta A (geração 1) e liga a conta B (geração 1) produz `${clinicaId}:medx:1:paciente:123` nas duas, e o casamento errado do LG-6 volta inteiro.

**Correção na R8.** Uma de duas:
- o HMAC inclui o **`conta_do_medx_id`** (uuid) além da geração: `${clinicaId}:${provedor}:${contaDoMedxId}:${geracao}:${tipo}:${id}`. É o que a R5 já faz no índice global;
- ou a geração mora na **integração da clínica** e sobe toda vez que `conta_do_medx_id` muda.

**Também falta na R8:**
- **Quando a geração sobe.** Ela sobe só quando a conta muda. "Trocar a chave da conta" na mesma conta **não** sobe, senão perde todos os vínculos sem motivo.
- **O que acontece com as linhas existentes** (R11). A fórmula do HMAC muda, e o HMAC não é reversível. Toda linha `medx` em `pacientes_externos` e `compromissos_externos` deixa de casar: o resultado é cartão em dobro e supressão perdida. A R11 precisa de um passo: *"o deploy confere zero linhas `medx` nas duas tabelas; se houver, a fórmula antiga vale como geração 0 dessas linhas, ou vai para o dono antes de migrar"*.

### LG-8 (novo): na troca de conta, quem pediu para sair volta a ser cadastrado. BLOQUEIA

A R8 diz que, na geração nova, "a supressão fica, e a conta nova a consulta pelo caminho de telefone e nome (B.7)". **Esse caminho não existe para quem foi anonimizado.**
- A supressão de `pacientes_externos` (0093) é **só** o HMAC do id do MedX, que é justamente o que muda de uma conta para outra.
- `porTelefoneOuNome` (`sincronizacao.ts:542`) busca em `pacientes`. Um paciente anonimizado não tem nome nem telefone, então a busca não acha nada e cai em `cadastrar`.

O desativado está coberto, porque continua com nome e telefone. O anonimizado a pedido do titular não está.

O cenário é o que a própria v2 torna esperado: a clínica sai da conta do titular e liga a conta própria, para onde os pacientes foram cadastrados de novo, com ids novos. Na primeira consulta dessa pessoa, o FIR a recadastra com nome e telefone, e o pedido de eliminação é desfeito. É a B3 do parecer de origem, reaberta pela troca de conta.

**Correção na R8.** Uma de duas:
- **(a)** Ao anonimizar um paciente com vínculo MedX, gravar também como supressão o HMAC do telefone e o HMAC do nome normalizados (o padrão de `supressoes_de_contato`, que a B3 original já pedia). O `porTelefoneOuNome` consulta essa supressão antes de `cadastrar`.
- **(b)** Enquanto (a) não existir: mudar de geração numa clínica que tem supressão **pausa a agenda**, com o aviso do catálogo "há pacientes que pediram para sair; confira antes de ligar a nova conta". A supressão também entra como dívida, com o gatilho "primeira troca de conta numa clínica com supressão".

**Teste e2e:** anonimizar a pedido um paciente da conta A, trocar para a conta B com a mesma pessoa (mesmo nome e telefone, outro id) e rodar três leituras. Resultado esperado: zero pacientes e zero cartões.

### Veredito final (2026-11-24, depois das correções)

**Aprovado pelo gate LGPD.** Pode virar tickets. Reli na fonte as seções R7, R8, R9, R10, R10.1, R11 e a lista de testes.

| | Situação |
|---|---|
| LG-1 | Resolvido. A R7 grava o `conta_do_medx_id` na autorização, a mudança de conta invalida a autorização, e o texto segue a ADR 0017 ("o titular autorizou o uso nesta clínica [...] o termo não afirma que a clínica 'é do mesmo titular'") |
| LG-2 | Resolvido. O teste do leitor está na lista |
| LG-3 | Resolvido: o modo profissionais saiu |
| LG-4 | Resolvido. A R9 diz quem apaga: o worker, no início de todo teste e de toda rodada; o painel só lê linhas com menos de 24 h; a `impressao_da_unidade` está na denylist |
| LG-5 | Resolvido. A R10 tem as linhas novas (posse de agendamento, supressão por telefone e nome, faturamento de escolha inativa, linhas de antes do filtro) e um job diário de retenção, que cobre a D-L4 nesta entrega |
| LG-6 | Resolvido. O `conta_do_medx_id` (uuid) entra no HMAC; "Trocar a chave da conta" não muda a conta; o passo 2 da R11 confere que há zero linhas `medx`, e se houver, a decisão vai para o dono com a recomendação de tratá-las como "conta 0" |
| LG-7 | Resolvido |
| LG-8 | Resolvido. A supressão por HMAC de telefone e de nome é gravada ao anonimizar e consultada antes de cadastrar, para qualquer agenda externa, e o teste e2e está na lista |
| R-1 | Incorporada (R10.1) |

**Notas para os tickets (não bloqueiam):**
1. **Supressão só pelo nome.** A R8 ignora o compromisso quando "o telefone **ou** o nome" batem. Com o nome sozinho, uma homônima de quem pediu para sair perde o cartão, e ninguém fica sabendo, porque a clínica vê só a contagem. Para a LGPD esse é o lado seguro, mas é um defeito de rotina. Proposta para o T4: o telefone suprime sozinho; o nome sozinho não cria cartão, mas gera uma proposta "conferir" para a recepção, sem dizer que a pessoa pediu para sair. A decisão é do `product-rotina-clinica`.
2. **Título do spec.** O título ainda diz "várias clínicas do mesmo titular". Ajuste de redação ao virar ADR: "uma conta do MedX de um titular, usada em várias clínicas".
3. **`retencao.md` no mesmo PR do T1**, com as linhas da R10, como a própria R10 exige. Atualizar também a D-L4 em `docs/dividas.md`, marcando-a como paga pelo job diário quando ele existir.
