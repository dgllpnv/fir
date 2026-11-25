# Tickets — MedX por grupo

- **Spec:** [`medx-o-que-e-desta-clinica.md`](medx-o-que-e-desta-clinica.md), aprovado no gate de risco em 24/11.
- **ADR:** [`2026-11-24-medx-por-grupo`](../adr/2026-11-24-medx-por-grupo.md).
- **Ordem:** T1 → T2 → T3 → (T4 ∥ T5) → T6.
- **Fechamento:** cada ticket fecha com `pnpm typecheck && pnpm turbo run test --concurrency=1 && pnpm build`.

**Seams** (os mesmos de [`integracao-medx-tickets.md`](integracao-medx-tickets.md)):
- HTTP da API;
- repositórios sobre Postgres real;
- `packages/domain` puro;
- `LeitorDoMedx` com o servidor MedX falso.

Nenhum seam novo.

---

## T1 — Banco: conta, escolha, posse, faturamento por escolha, transição (R1–R4, R7, R8, R10, R11)

**Migration nova, a próxima livre depois da 0115.** Forward-only.

**Conta do MedX**
- [x] `contas_do_medx` (`id uuid`, `impressao_da_chave_vigente`).
- [x] `impressoes_da_conta_do_medx` (`impressao_da_unidade` PK global, `conta_do_medx_id`).
- [x] As duas tabelas têm RLS `FORCE` sem policy e nenhum GRANT a papel da aplicação. Uma guarda pós-migration confere isso.

**Integração da clínica**
- [x] `integracoes_da_clinica` ganha:
  - `conta_do_medx_id`;
  - a escolha (`escolha_id`, `unidade_externa_id`, nome e cidade da unidade, `impressao_da_unidade`, `setor_id`, nome do setor);
  - `faturamento_escolha_lida`;
  - a autorização do titular (nome, quem assinou, `conta_do_medx_id` autorizado, versão).
- [x] `conta_externa_id` vira `usuario_externo_id`, e a UNIQUE global dele cai.
- [x] UNIQUE nas escolhas ativas:
  - global `(provedor, impressao_da_unidade)`;
  - `(conta_do_medx_id, unidade_externa_id)`;
  - `(conta_do_medx_id, setor_id)`.

**Tabelas novas**
- [x] `catalogo_do_teste`: RLS por clínica, `SELECT` para `fir_painel` e `fir_integracoes`, nada para `fir_app`. Fica na denylist.
- [x] `posse_de_agendamento_externo`: `clinica_id`, RLS por clínica, índice UNIQUE global sobre o HMAC. Fica na denylist.

**Gatilhos e funções**
- [x] Gatilhos da R3:
  - `BEFORE` na integração e na escolha, com trava da conta, R2 e chave vigente;
  - `AFTER` em `participacao_clinica_grupo` e `grupos.ativo`: apagam chave, escolha, autorização e posses, desligam e gravam a trilha na clínica afetada.
- [x] Funções `SECURITY DEFINER`, com o EXECUTE da R3 e a guarda pós-migration:
  - `conta_do_medx_admissivel()`;
  - `unidades_tomadas_na_conta()`;
  - `resolver_conta_do_medx(impressoes)`;
  - `clinicas_da_conta()`.
- [x] CHECK:
  - agenda ligada exige setor e autorização da conta atual;
  - faturamento ligado exige unidade e autorização da conta atual.

**Faturamento por escolha**
- [x] `leituras_de_faturamento_externo` e `historico_de_faturamento_externo` ganham `escolha_id` e `unidade_externa_id`.
- [x] A UNIQUE passa a ser `(clinica_id, provedor, escolha_id, dia)`.
- [x] As linhas existentes ficam com `escolha_id NULL`.

**Supressão**
- [x] Supressão por HMAC de telefone e de nome (R8), gravada ao anonimizar a pedido.

**Transição (R11)**
- [x] A migration registra no log as contagens.
- [x] Ela desliga as integrações ligadas sem escolha **antes** dos CHECK.

**Cofre**
- [x] O HMAC dos ids externos passa a incluir o `conta_do_medx_id`: `${clinicaId}:${provedor}:${contaDoMedxId}:${tipo}:${id}`.
- [x] Entram as impressões da unidade e do agendamento, cada uma com rótulo próprio.

**Retenção**
- [x] Job diário de retenção no `worker-integracoes` (R10).
- [x] Isso paga a D-L4 para o MedX: atualizar `docs/dividas.md`.

**Testes contra Postgres real**
- [x] Duas contas criadas ao mesmo tempo dão uma conta e uma recusa.
- [x] Gravações concorrentes da mesma unidade: só uma passa.
- [x] Sair do grupo, entrar num segundo grupo e desativar o grupo: segredo `NULL` na mesma transação.
- [x] Voltar com a mesma chave não liga com a autorização antiga.
- [x] `UPDATE` manual que quebra a R2 é recusado.
- [x] `fir_app` sem `EXECUTE` e sem `SELECT` nas tabelas novas.
- [x] Os CHECK.
- [x] Posse invisível para outra clínica.
- [x] Migration da transição.
- [x] Nenhum HMAC na trilha.

**Notas da implementação (T1, 2026-11-24)** — migration `0116_medx_por_grupo.sql`; testes em `apps/api/src/integracoes/medx-por-grupo.e2e.test.ts` (18, Postgres real), `teste/arquitetura-do-medx-por-grupo.test.ts`, `reativar.e2e.test.ts` (supressão) e `cofre-de-integracoes.test.ts`.
- **`conta_externa_id` não foi renomeada no banco (expand/contract):** `usuario_externo_id` nasce ao lado, preenchida com o valor dela, e todo o código passou a usar a nova. A coluna antiga fica obsoleta (COMMENT) e sai num release seguinte. As UNIQUE `integracao_conta_unica` e `integracao_chave_unica` caíram, e a CHECK `ligar_exige_termo_e_verificacao` deu lugar às duas CHECK novas.
- **Chave vigente (SG final 2), leitura adotada:** a recusa `conta_do_medx_outra_chave` vale quando **outra clínica da conta usa a chave vigente**. Sem ninguém nela, a chave nova assume; e a chave sai de conta que nenhuma integração usa mais. Sem isso, uma conta cujas clínicas removeram a chave ficaria presa a ela até a retenção, e a mesma chave não poderia ser a de outra conta (`conta_do_medx_chave_unica`).
- **R2 numa função só:** `conjunto_admissivel_na_conta_do_medx(uuid[])` serve o gatilho BEFORE, a reavaliação AFTER (participação e `grupos.ativo`) e as funções de consulta. Na mudança de grupo saem as clínicas afetadas; se o resto também não é admissível, sai a conta inteira (falha fechada).
- **`motivo` de `conta_do_medx_admissivel()`:** `sem_conta`, `outra_chave` e `nao_pode_usar` (valor único de toda recusa da R2, SG-4). Os nomes só saem quando admissível.
- **Colar a chave (painel) esquece a conta e a escolha;** a autorização do titular fica, presa à conta dela, e volta a valer se o teste cair na mesma conta. "Trocar a chave da conta", que preserva a escolha, é do T3. O painel passou a recusar ligar sem escolha (409 "Escolha qual clínica do MedX é esta antes de ligar.") e sem autorização da conta atual; a recusa do gatilho vira 409 com a mensagem única.
- **GRANT novo para `fir_integracoes`:** `UPDATE` das colunas do segredo (SG-10), da conta, de `usuario_externo_id`, da escolha e de `faturamento_escolha_lida`. O teste "fir_integracoes não reescreve o segredo" passou a cobrir termo, autorização e `escolha_id`.
- **`fir_app` lê** `posse_de_agendamento_externo` e `supressoes_de_agenda_externa` (SELECT, INSERT, DELETE; sem UPDATE): a conciliação da agenda roda como `fir_app` e a desativação a pedido grava a supressão. Das tabelas novas, `catalogo_do_teste`, `escolhas_inativas_do_medx` e as duas da conta ficam sem nenhum privilégio de `fir_app` (testado).
- **Supressão gravada ao desativar com a razão `pediu-para-sair`** (e apagada ao reativar a pedido): não existe procedimento de anonimização de paciente no código; o "a pedido" do FIR é essa razão. Quando a anonimização existir, ela põe `paciente_id` NULL e a supressão fica.
- **Tabela nova `escolhas_inativas_do_medx`:** o relógio dos 90 dias do faturamento de escolha que deixou de ser ativa (o gatilho registra a anterior a cada troca) e o marcador das linhas de antes do filtro (`escolha_id NULL`). `integracoes_da_clinica` ganhou `sem_conta_desde` (relógio dos vínculos) e `pacientes_externos` ganhou `conta_do_medx_id` (preenchido pelo gatilho), para apagar os vínculos de outra conta (R8).
- **R11.4 (escolha automática da unidade única) não é possível na migration:** ninguém conhece a conta nem o catálogo antes do primeiro teste. Fica para o T2, no primeiro teste verde depois do deploy. A transição desliga o que estava ligado (2 integrações no banco local) com "Escolha qual clínica do MedX é esta." e registra as contagens no log do deploy (`migrar.ts` passou a imprimir os `RAISE NOTICE`).
- **Retenção:** job `retencao-do-medx` diário (06:35 UTC) no worker-agenda, uma clínica por vez em `comoIntegracoes`; `FIR_INTEGRACOES_PEPPER` entrou no ambiente do worker em `infra/producao/docker-compose.yml` (o T2 precisa dele para as impressões).
- **Apoio de teste:** `apps/api/src/integracoes/__tests__/escolha-de-teste.ts` grava o que T2/T3 gravariam (conta, escolha, autorização) para os testes antigos que ligam a integração.

## T2 — Teste de conexão: impressões, conta, setores, instantâneo (R1, R2, R9)

**O que o worker lê**
- [x] `/financas/unidades` e `/agenda/setores`, com lista branca e `strip`.
- [x] O `documento` fica só em memória, para o HMAC.
- [x] Tetos: 500 itens, limite de páginas, cursor repetido aborta.
- [x] Os nomes passam por `nomeSeguro`.

**O que o worker faz**
- [x] Resolve a conta com `resolver_conta_do_medx`.
- [x] Junta à conta as impressões vistas.
- [x] Detecta conta ambígua.
- [x] Confere a chave vigente.
- [x] Grava o instantâneo e apaga os que passaram de 24 h.
- [x] Em troca de chave com teste verde na mesma conta, propaga o selo para cada clínica de `clinicas_da_conta()`, cada uma no seu `comoIntegracoes`, e chama `esquecer` da sessão.
- [x] A escolha automática da R11.4 (deixada pelo T1).

**Mensagens**
- [x] As mensagens da R1 e da R2.
- [x] Uma recusa só, sem nome de clínica fora do grupo.

**Limites**
- [x] Limite de teste por conta.

**Testes (MedX falso)**
- [x] Mesma conta com outro token.
- [x] Documento mudou.
- [x] Conta ambígua.
- [x] Outro grupo.
- [x] Instantâneo sem campos proibidos.
- [x] Propagação só depois do verde.

**Notas da implementação (T2, 2026-11-24)** — `teste-de-conexao.ts` reescrito; `leitor-do-medx.ts` ganhou `catalogoDeUnidades` e `catalogoDeSetores` (o `unidades()` de contagem saiu); `medx/mensagens-da-conta.ts` novo; `AberturaDeIntegracoes.selar` (cofre); migration `0117_conta_do_medx_pela_chave.sql`. Testes: `teste-de-conexao-da-conta.e2e.test.ts` (12, Postgres real, MedX falso por token), `teste-de-conexao.e2e.test.ts` (ajustado), `leitor-do-medx.test.ts`, `mensagens-da-conta.test.ts`, `cofre-de-integracoes.test.ts`. Cada peça foi desligada e o teste dela falhou (ver o relatório do T2).
- **0117, e não edição da 0116.** Duas correções no banco que o T2 revelou:
  1. `resolver_conta_do_medx(impressoes, impressao_da_chave DEFAULT NULL)`: a conta em que a chave é a vigente entra nas candidatas (NG-1-v2). Sem isso, a conta de uma unidade só cujo documento mudou no MedX virava uma conta nova (perdendo autorização e vínculos). **A chave só é passada quando já foi provada nesta conta** (o último teste desta clínica, com esta chave, foi verde e caiu nela): a chave recém-colada, ou a de "Trocar a chave da conta" — que muda a vigente antes de qualquer teste —, não serve de prova, senão um token de outra conta juntaria as unidades dela a esta (SG-10). Resíduo aceito: se o documento de **todas** as unidades mudar no mesmo intervalo em que um teste falhou por outro motivo (MedX fora do ar), o teste seguinte cai em conta nova e recusa com "Esta chave é de outra conta do MedX"; colar a chave de novo resolve.
  2. O gatilho `integracao_do_medx_regras` confere a **R2 antes da chave vigente**. Na 0116, uma clínica de outro grupo testando outro token da conta recebia "já está ligada com outra chave" — a recusa revelava que a conta existe noutro lugar (SG-4). Agora fora do grupo é sempre "não pode ser usada nesta clínica", na mesma ordem de `conta_do_medx_admissivel()`.
- **A integração não muda de conta pelo teste.** Se a linha já tem conta e o teste cai em outra, é recusada com "Esta chave é de outra conta do MedX. Nada foi trocado nas outras clínicas." (R1, passo 4), e o que o resolver fez nesse teste volta atrás (SAVEPOINT): nenhuma conta nova nem impressão juntada. Mudar de conta é colar a chave de novo (o painel esquece a conta).
- **A recusa do gatilho é traduzida pelo nome da constraint** (`conta_do_medx_fora_do_grupo`, `conta_do_medx_outra_chave`; `conta_do_medx_chave_unica` vira "ambígua"), num SAVEPOINT; o erro do banco nunca vai para o log. Depois do UPDATE o worker chama `conta_do_medx_admissivel()`: o gatilho não confere nada quando nem a conta nem a chave mudam (a clínica pausada por "Trocar a chave" testando a chave antiga), e é a função que recusa com "outra chave".
- **A escolha sobrevive** ao teste quando a impressão da unidade e o id do setor escolhidos estão entre os vistos; senão sai (unidade e setor), as ligações desligam, `ultimo_erro` = "Confira qual clínica do MedX é esta." e a trilha leva o motivo. Vale também para cada clínica que recebe a chave propagada.
- **Propagação (SG-10):** depois do commit da clínica testada, para cada outra clínica de `clinicas_da_conta()` com a mesma conta e outra chave: `AberturaDeIntegracoes.selar` com o AAD dela (a pública sai da privada; nenhuma variável nova) e o resultado do teste (é a mesma chave: mesmo usuário e escopos), no `comoIntegracoes` dela, com motivo na trilha. Quem já tem a chave é pulado (reentrante). `esquecer` em todas as clínicas da conta. Uma falha não impede as outras (só a contagem no log).
- **R11.4:** só para quem ainda não tem escolha, com 1 unidade e 1 setor no catálogo, a conta só nesta clínica, o termo e a autorização do titular **desta** conta. Copiada do instantâneo, motivo "Escolha automática…" na trilha, e o instantâneo sai. No primeiro teste depois do deploy a autorização ainda não existe (ela exige a conta, que só o teste conhece), então na prática a automática acontece no teste seguinte à autorização (T3).
- **Limite por conta (SG R-1):** no worker, em memória, pela impressão da chave e pela conta quando já conhecida: 4 por minuto e 20 por hora. Estourado, não chama o MedX e não é veredito: grava `verificada_em` e `ultimo_erro` = "Muitos testes seguidos na mesma conta do MedX…", sem mexer na verificação nem nas ligações. O escalonamento das **rodadas** da mesma conta fica com T4/T5.
- **Instantâneo:** o teste apaga os de mais de 24 h no início (mesmo sem chave), substitui o anterior no verde e apaga no recusado. Apagar no início de cada **rodada** fica com T4/T5 (a retenção diária já cobre).
- **`/agenda/setores`:** o OpenAPI não descreve a paginação; sem `page`, é uma página só. A forma se confirma na calibração C.0, passo 1.
- **"Esta conta do MedX já é usada em Clínica X, do mesmo grupo."** está em `contaUsadaNoGrupo`, para o painel (T3), com os nomes de `conta_do_medx_admissivel()`. O worker não a grava em `ultimo_erro`, que o balcão também lê.
- **Alertas (R10.1) no log, só com id e contagem:** conta ambígua, teste em outra conta, mudança de conta numa clínica, a mesma conta numa clínica nova, escolha que saiu, chave propagada.
- **Para o T3:** "Trocar a chave da conta" precisa manter a conta, mudar a vigente e pôr `verificacao = 'nao_verificada'` (é isso que impede a chave nova de servir de prova da conta).

## T3 — Painel: escolher, trocar a chave da conta, autorização (R4, R7)

**Rotas do Operador**
- [x] `PUT .../escolha` (unidade e setor):
  - [x] só ids do instantâneo do último teste verde da chave atual, senão 422;
  - [x] grava a impressão copiada do instantâneo;
  - [x] exige a confirmação do titular para trocar;
  - [x] devolve o aviso de recálculo das metas.
- [x] `PUT .../autorizacao`: os campos da R7, gravando o `conta_do_medx_id`.
- [x] "Trocar a chave da conta": sela só nesta clínica e muda a chave vigente.
- [x] "Marcar escolha como errada" (LG-7): os cartões abertos daquela escolha vão para a revisão da clínica.

**Testes**
- [x] Rotas e2e pela HTTP da API.
- [x] A sessão de clínica não alcança nenhuma rota.
- [x] Nenhum `23505.detail` em resposta nem em log.

**Notas da implementação (T3, 2026-11-24)** — migration `0118_painel_do_medx_por_grupo.sql`; `integracoes-no-painel.service.ts` e `.controller.ts`; contratos em `packages/contracts/src/integracoes.ts`. Testes: `painel-do-medx-por-grupo.e2e.test.ts` (12, HTTP da API com a sessão do painel, Postgres real, e o teste de conexão do worker com o MedX falso gravando o instantâneo). Cada regra foi desligada e o teste dela falhou (16 mutações: conferência do instantâneo, chave do instantâneo, prazo de 24 h, confirmação do titular, autorização antes do verde, troca sem mudar a vigente, troca deixando `ok`, tradução do 23505 da unidade, tradução de todo 23505, aviso das metas, contagem dos cartões anteriores, `@SoOperador`, marcar a ativa, cartões concluídos, escolha de outra clínica, a vigente roubada de outra conta).
- **Rotas** (todas sob `@SoOperador`, `v1/superadmin/clinicas/:clinicaId/integracoes`):
  - `GET catalogo` — classificada em `financeiro/rotas-de-conferencia.ts` como fora da conferência (catálogo, sem valor nem dia); o instantâneo válido (R9): `testadoEm`, unidades (`id`, `nome`, `cidade`, `razaoSocial` só quando o nome se repete — LG R-4, `tomadaPor` com o nome da clínica do mesmo grupo, `indisponivel`) e setores (`id`, `nome`). Não estava no ticket; sem ele a escolha não tem de onde sair. Nunca a impressão.
  - `PUT escolha` `{ unidadeId, setorId, confirmacaoDoTitular? }` → `EscolhaDoMedxGravada` (`integracao`, `avisoDasMetas`, `escolhaAnterior: { escolhaId, cartoesAbertos }`, que é o "quantos cartões abertos vieram da escolha anterior" do LG-7).
  - `PUT autorizacao` `{ titularNome, assinadaPor, assinadaEm, versao }` (a conta vem do banco; campo a mais é 400).
  - `PUT chave-da-conta` `{ chave }` ("Trocar a chave da conta").
  - `PUT escolhas/:escolhaId/errada` `{ motivo }` → `{ escolhaId, cartoesEmRevisao }`.
  - `IntegracaoNoPainel` ganhou `escolha`, `autorizacaoDoTitular` (com `daContaAtual`) e `contaNoGrupo` (a frase de `contaUsadaNoGrupo`, só com a conta admissível).
- **"Instantâneo válido"** é uma constante SQL (`INSTANTANEO_VALIDO`): `verificacao = 'ok'`, `catalogo_do_teste.impressao_da_chave = integracoes_da_clinica.impressao_da_chave` e menos de 24 h. A impressão nunca chega ao JavaScript: a escolha é um `UPDATE` com CTE sobre o instantâneo. 422 com mensagem fixa para unidade e setor, de outra conta, de outra chave ou vencido; o tipo também conta (id de unidade no campo do setor é 422).
- **Primeira escolha x troca.** Troca é haver unidade ou setor e o par mudar (inclusive tirar um deles). Sem a confirmação, 409 e nada é gravado; com ela, `app.motivo` leva "confirmada pelo titular: QUEM, em DIA" para a trilha da clínica (o gatilho de auditoria grava de → para com nome e `escolha_id`) e a do painel. A primeira escolha não pede confirmação: a autorização do titular a cobre (termo no `CONTEXT.md`). O aviso das metas (NG-4) sai só quando a unidade muda de uma para outra; só o setor, não.
- **Tirar o setor desliga a agenda; tirar a unidade desliga o faturamento** (as CHECK da 0116). Trocar mantém ligado: ler pelo setor ou pela unidade nova é do T4/T5.
- **"Trocar a chave da conta"**: a função nova `trocar_chave_da_conta_do_medx(impressão)` (SECURITY DEFINER, só `fir_painel`) trava a conta, confere a R2 e muda a vigente; o painel sela a chave só nesta clínica na mesma transação, mantém a conta, a escolha e a autorização, e põe `verificacao = 'nao_verificada'` (a chave nova não serve de prova da conta; nota do T2). **Por isso esta clínica desliga agenda e faturamento** (as CHECK exigem teste verde) e o Operador religa depois do teste. As outras clínicas não são tocadas: pausam por derivação, e o teste verde propaga (testado ponta a ponta). Sem conta, 409 ("Cole a chave e use Testar conexão"); chave que é a vigente de outra conta em uso, 409 com `outra_conta` (`conta_do_medx_chave_unica`).
- **Recusas do banco viram exceção pelo nome da constraint** (`recusaDaEscrita`/`escrever`, também no `ligar`): as do gatilho (`conta_do_medx_fora_do_grupo`, `conta_do_medx_outra_chave`) dão a mensagem única "Esta conta do MedX não pode ser usada nesta clínica."; `escolha_unidade_unica[_na_conta]` e `escolha_setor_unico_na_conta` dão mensagens próprias sem nome nem valor; **toda outra 23505 vira 409 genérico**, então nenhum `detail` sai em resposta nem em log (o teste captura `console` e `stdout`/`stderr`).
- **A lista de revisão (LG-7), mínima:** `compromissos_externos.escolha_id` nasce na 0118 (nullable; **o T4 grava**); `escolhas_erradas_do_medx` (clínica, escolha, motivo) e `cartoes_em_revisao_do_medx` (clínica, tarefa, escolha, e a decisão `excluir`/`manter` com quem e quando, ainda NULL). As duas com RLS forçada, trilha, sem GRANT para papel nenhum. "Cartão aberto" é `tarefas.status = 'aberta' AND excluida_em IS NULL`, ligado pela `compromissos_externos.tarefa_id`. Só uma escolha **inativa** se marca (está em `escolhas_inativas_do_medx`; a ativa é 409 "Troque a escolha antes"), de outra clínica é 404, e marcar de novo não duplica (reentrante). As funções `marcar_escolha_do_medx_como_errada` e `cartoes_abertos_da_escolha_do_medx` são SECURITY DEFINER só para `fir_painel`, com o filtro de clínica escrito (o dono tem BYPASSRLS): o painel não ganha leitura de tarefa nem de compromisso.
- **Fora do T3, a fazer:** a tela da clínica que lista os cartões em revisão e grava a decisão (rota do balcão, permissão, GRANT de `SELECT`/`UPDATE` da decisão para `fir_app`) — ticket novo; a tela do Operador é do T6. Setor tomado por outra clínica não aparece no catálogo como "indisponível" (não há função que o diga sem revelar a outra clínica); a escolha recusa com 409. Uma escolha inativa só se marca enquanto a retenção não a apagou (90 dias).

## T4 — Agenda por setor (R5)

**Leitura e conferência**
- [x] A leitura pede `SetorId`, nunca `Setor` nem `IncluirContato`.
- [x] B.0: só `setor.id` e `profissional.id`, em memória.
- [x] Conferência de cada item: um só fora do setor aborta a rodada.

**Posse do agendamento**
- [x] Tomada com `ON CONFLICT DO NOTHING`.
- [x] Liberada nos três casos.
- [x] "Foi para outra clínica do MedX": sai do fluxo sem Recontatar.
- [x] `fora_do_filtro_em` e a proposta à recepção.

**Outros**
- [x] `escolha_id` no compromisso e no ciclo.
- [x] Supressão por telefone (ignora) e por nome (proposta "Conferir esta consulta").
- [x] A rodada confere `conta_do_medx_admissivel()` antes de abrir a chave.
- [x] Escalonar as rodadas da mesma conta e o limite por conta nas rodadas (deixados pelo T2).

**Testes (transporte falso)**
- [x] MedX que ignora o `SetorId`.
- [x] Agendamento que muda de setor.
- [x] Troca de setor com 200 conhecidos.
- [x] O mesmo agendamento em duas clínicas.
- [x] Anonimizado na conta A e lido na conta B.
- [x] `setor.nome` fora do cartão, do log e do payload.
- [x] Três leituras iguais.

**Notas da implementação (T4, 2026-11-25)**

- **Banco:** a migration `0119_agenda_do_medx_por_setor.sql` adiciona `compromissos_externos.fora_do_filtro_em` e `fora_do_filtro_motivo` (`outra_clinica` | `filtro_mudou`, os dois juntos ou nenhum), `ciclos_da_agenda_externa.escolha_id` e `posse_de_agendamento_externo.uid_externo`, por onde a posse é liberada a partir do compromisso, sem o id cru. O gatilho `filtro_da_agenda_do_medx_mudou()` dispara quando muda `setor_id` ou `conta_do_medx_id`. Ele toma o mesmo `FOR UPDATE` da linha da agenda que a conciliação usa, marca os compromissos `filtro_mudou` e, se a escolha foi apagada ou a conta trocou, apaga as posses na mesma transação.
- **Leitura** (`agenda-do-medx.ts`):
  - pede `SetorId`. O schema declara `setor: {id}` e o Zod tira o resto; `profissional` nem é declarado;
  - cada página é conferida; um item de outro setor, ou sem setor, lança `fora_do_filtro` antes de qualquer gravação. O log diz só a contagem;
  - a confirmação por id confere `setor.id`: setor diferente vai para `foramParaOutraClinica`, e sem setor fica não decidido.
- **Falha fechada:** `conta_do_medx_admissivel()` vai na mesma consulta que lê a chave cifrada. Quando a conta não é admissível, a rodada lança `pausada_pela_troca` ou `nao_pode_usar` antes de `abrir`.
- **Ritmo:** `RitmoDaContaDoMedx` (`ritmo-da-conta.ts`) espaça em 10 s as rodadas da mesma conta e limita a 6 por minuto e 90 por hora. A instância é uma só por processo, criada no `worker-agenda`. Acima do teto, a rodada é `limite_da_rodada` e não fala com o MedX.
- **Conciliação** (`sincronizacao.ts`):
  - sob o lock da agenda, confere de novo se a `escolha_id` lida ainda é a da clínica; se a troca aconteceu no meio, nada é aplicado;
  - a posse é tomada (`INSERT ... ON CONFLICT DO NOTHING`) antes de criar o cartão, e renovada quando o compromisso futuro reaparece. Se outra clínica tem a posse, conta `deOutraClinica`;
  - "foi para outra clínica": marca `outra_clinica`, libera a posse e encerra o cartão aberto em agendado ou confirmado, com `status = cancelada`, etapa `encerrado` e a nota "foi para outra clínica do MedX". É a semântica de cancelamento que já existe, sem Recontatar e sem apagar;
  - `filtro_mudou`: o cartão fica (regra 27). A proposta é a contagem `foraDoFiltro` no resumo da agenda, ao lado dos outros contadores de conciliação; não é um segundo mecanismo. A recepção decide pelo que o cartão já oferece (excluir, ou mover para fora de agendado/confirmado), e a rodada seguinte libera a posse. Sem decisão, a posse sai quando a consulta passa.
- **Supressão:** é consultada só antes de **cadastrar**, depois de nenhum paciente ativo ou desativado bater:
  - telefone bate: ignora e conta `suprimidos`;
  - só o nome bate: uma tarefa simples "Conferir esta consulta", com dia e hora, sem paciente e sem a razão, ligada pelo `compromissos_externos`. Por isso não se repete e nunca é recriada.
- **`escolha_id`** gravada em cada compromisso novo e em cada ciclo, inclusive no que falhou. O setor nunca é gravado.
- **Provas:**
  - `agenda-por-setor.e2e.test.ts`: 15 testes, Postgres real e MedX falso;
  - `ritmo-da-conta.test.ts`: 4 testes;
  - `agenda-do-medx.e2e.test.ts`: os 21 que já existiam continuam verdes;
  - 19 mutações, uma por regra. Com cada peça desligada, o teste falhou, e voltou a passar ao religar. O fora do filtro tem duas guardas independentes, o SQL e o filtro dos sumidos; só desligar as duas derruba o teste.
- **Fora do T4:**
  - tela da proposta e botão "manter" (D-L6);
  - cartão que vai para outra clínica e volta não reabre sozinho (D-L7);
  - as rodadas de faturamento ainda não usam a falha fechada nem o ritmo. É o T5, que deve usar a mesma instância de `RitmoDaContaDoMedx`.

## T5 — Faturamento por unidade (R4, R6)

**Leitura e conferência**
- [x] A leitura pede `UnidadeId`, e a lista branca tem `unidade.id`.
- [x] Todo lançamento precisa ter a unidade escolhida; nulo ou outra unidade aborta.
- [x] Antes de ler, a rodada confere a impressão da unidade e pausa se mudou.

**Linhas por escolha**
- [x] As linhas são gravadas por `escolha_id`.
- [x] A releitura completa acontece quando a escolha lida difere da ativa, e cobre desde o dia mais antigo gravado.
- [x] A trava de leitura vazia e a guarda de leitura superada comparam por escolha.
- [x] A meta medida pelo MedX fica `null` com "leitura incompleta" até a releitura terminar.

**Testes**
- [x] Domínio, com fast-check: partição `Σ escolhidas = conta − sem unidade − não escolhidas`, incluindo `33.3350 / 66.6650 / 10.00`.
- [x] Exclusividade.
- [x] Unidade 1 da conta X e depois unidade 1 da conta Y:
  - [x] nenhum centavo de X nos Indicadores;
  - [x] a cobertura fica "incompleta";
  - [x] Y sem pagamento não cai na trava de leitura vazia.
- [x] E2e: duas clínicas, duas unidades e um lançamento sem unidade.

**Notas da implementação (T5, 2026-11-25)**

- **Banco:** a migration `0120_faturamento_do_medx_por_unidade.sql` só dá a `fir_app` o `SELECT` de `faturamento_escolha_lida`. É por essa coluna que o leitor único do balcão sabe que a releitura de uma troca não terminou. Uma guarda confere que `fir_app` continua sem ler impressão, conta e segredo. As colunas por escolha eram do T1, que já gravava pela escolha ativa (conferido).
- **Domínio** (`packages/domain/src/faturamento-externo.ts`):
  - `daUnidade(itens, unidade)` é a conferência do filtro. Devolve `Result`; o erro `fora_da_unidade` traz a contagem;
  - `porUnidade(itens)` é a partição da conta (C.0, "fora de todas as clínicas");
  - "sem unidade" é `null`, e só isso. O id é texto do inteiro com sinal.
- **Leitura** (`faturamento-do-medx.ts`), nesta ordem:
  1. apaga o instantâneo de mais de 24 h (LG-4);
  2. lê `conta_do_medx_admissivel()` na mesma consulta da chave cifrada. Se não for admissível, falha com `pausada_pela_troca` ou `nao_pode_usar` antes de abrir a chave;
  3. espera a vez da conta em `RitmoDaContaDoMedx`. A instância é **obrigatória** no construtor (sem padrão), e o worker passa a mesma da agenda;
  4. abre a chave e confere o catálogo `/financas/unidades`;
  5. lê `/financas/lancamentos` com `UnidadeId` em toda janela. Cada página passa por `daUnidade` sobre **todos** os itens, inclusive os sem fatura e os sem pagamento, antes de qualquer item ser aceito. Um só de fora lança `fora_da_unidade` (mensagem nova no catálogo `erros.ts`), e nada é gravado.
- **Pausa** (a impressão da unidade escolhida mudou, ou a unidade sumiu do catálogo):
  - junta as impressões vistas à conta por `resolver_conta_do_medx(impressões, chave)`. A chave é a vigente, porque a conta é admissível, e serve de prova. Se o resolver cair em outra conta ou ficar ambíguo, volta ao SAVEPOINT e nada se junta;
  - apaga a escolha como o teste de conexão faz (unidade **e** setor, com as duas ligações desligadas). É a regra da R1: "a escolha sobrevive só se a impressão escolhida estiver entre as vistas", e o teste seguinte faria o mesmo;
  - grava `ultimo_erro` e `faturamento_ultimo_erro` = "Confira qual clínica do MedX é esta." O `UPDATE` só vale se a escolha ainda for a da rodada; se não for, a rodada é "superada".
- **Troca (NG-3, NG-8):**
  - escolha lida ≠ ativa força a leitura completa, desde `min(dia)` gravado de qualquer escolha, ou 13 meses, o que for mais antigo;
  - a guarda "superada" compara também a `escolha_id` sob o advisory lock. Nada é gravado, nem `faturamento_releitura_em`;
  - a trava de vazio já era por escolha (T1).
- **Leitura incompleta:** `faturamentoLidoDoMedx` devolve `releituraPendente` quando a escolha lida ≠ ativa. Nesse caso não há nenhum dia lido, `coberturaCompleta = false` e `lidoEm = null`. `medirFaturamentoConferido` dá `medido = null` mesmo quando nenhum dia conta (I-9 sem caixa fechado), onde antes daria 0%. O KPI `faturamento_conferido` medido pelo MedX sem número leva `motivoSemValor = 'leitura_incompleta_do_medx'`.
- **Unidade e desde quando, só na API e no contrato.** A tela é do T6.
  - `UnidadeDoMedxNoSelo` (`{ nome, desde }`) fica em `contracts/comum.ts`;
  - no Painel, `ConferenciaMedx.unidadeDoMedx`, obrigatório;
  - em `PercentualDaMeta.unidadeDoMedx`, opcional e só na régua do MedX;
  - `desde` é o `escolhida_em`. Não é monetário e atravessa sem `valores`.
- **Apoio de teste:** `escolherNoMedxParaTeste` ganhou `opcoes.unidade` (id e impressão reais, para a rodada conferir) e `opcoes.lida` (para os testes que semeiam linhas à mão). Estes testes passaram a usar `lida: true`: `indicadores-do-medx`, `lacunas-da-tela` e `validador-t8`.
- **Provas:**
  - `faturamento-externo.test.ts` tem 8 testes novos, com fast-check: partição no período e por dia, exclusividade, MedX que ignora o filtro e o caso medido `33.3350 / 66.6650 / 10.00`;
  - `faturamento-por-unidade.e2e.test.ts` tem 16 testes, com Postgres real, MedX falso por conta e a HTTP dos Indicadores;
  - `faturamento-do-medx.e2e.test.ts` foi ajustado: o MedX falso recusa leitura sem `UnidadeId`;
  - 15 mutações, uma por regra. Com cada peça desligada, o teste falhou, e voltou a passar ao religar.
- **Fora do T5:**
  - a contagem "fora de todas as clínicas: N lançamentos" no painel (NG-6). É medida na calibração C.0 e tem a função de domínio pronta (`porUnidade`), mas não tem rota;
  - o rótulo "leituras de horários diferentes" numa soma de grupo (A-1). Hoje nenhuma tela soma o MedX de várias clínicas;
  - a tela (T6).

## T6a — Rotas do balcão: cartões em revisão e "saíram do filtro" (R5 LG-7, NG-7 b; D-L6)

- [x] Cartões em revisão (LG-7): a clínica lista e decide `excluir` ou `manter` (quem, quando); excluir pelo caminho de exclusão que já existe; nunca recria.
- [x] GRANT mínimo a `fir_app` na `cartoes_em_revisao_do_medx`, com RLS, e guarda pós-migration (0121).
- [x] Saíram do filtro (NG-7 b): lista das consultas futuras `filtro_mudou` com cartão aberto; decidir `manter` (explícito) ou `excluir`; a decisão libera a posse pela mesma regra da rodada.
- [x] D-L6 paga no servidor (`docs/dividas.md`).
- [x] "Conferir esta consulta": já aparece no balcão pelo caminho normal (lista de tarefas de quem responde pela agenda). Nada a fazer além do teste.

**Notas da implementação (T6a, 2026-11-25)**

- **Rotas** (todas `@Exige('config')`, a chave de `/v1/agenda-externa`; contratos em `packages/contracts/src/agenda.ts`):
  - `GET /v1/agenda-externa/cartoes-em-revisao` → `CartoesEmRevisaoDaAgenda` `{ cartoes: [{ tarefaId, descricao, pacienteNome|null, dia, hora|null, entrouEm }] }`, os pendentes com cartão aberto, o mais antigo primeiro;
  - `PUT /v1/agenda-externa/cartoes-em-revisao/:tarefaId` `{ decisao: 'excluir'|'manter', motivo? }` → `CartaoEmRevisaoDecidido` `{ tarefaId, decisao, decididaEm }`. Fora da revisão desta clínica, 404; já decidido com a mesma decisão, 200 com a que vale; com a outra, 409;
  - `GET /v1/agenda-externa/fora-do-filtro` → `ForaDoFiltroDaAgenda` `{ consultas: [{ tarefaId, descricao, pacienteNome|null, dia, hora|null, inicio }] }`, a mais próxima primeiro;
  - `PUT /v1/agenda-externa/fora-do-filtro/:tarefaId` `{ decisao: 'excluir'|'manter', motivo? }` → `ForaDoFiltroDecidido` `{ tarefaId, decisao }`. Fora da proposta, 404; repetir a decisão que já vale, 200.
  - `motivo` é o do Suporte Firmare, como em `DELETE /v1/tarefas/:id`. Campo a mais é 400.
- **Uma condição só:** `agenda/proposta-do-filtro.ts` (`naPropostaDoFiltro`, `liberarPosseDoQueSaiuDoFiltro`, `contarPropostaDoFiltro`) serve a rodada e a rota. A lista é exatamente a contagem `foraDoFiltro`.
- **Uma exclusão só:** `excluirNaTransacao` saiu de `EdicaoDeTarefasService.excluir` (que agora só a chama) e roda na transação da decisão: a mesma autorização (quem solicitou, ou `tarefas.equipe`), o estorno com `receber`, a recusa de sessão. Se ela recusa, nada é gravado.
- **Uma decisão por cartão, nas duas listas.** O mesmo cartão pode estar nas duas (a escolha errada foi trocada, então os compromissos dela saíram do filtro). Decidir em qualquer uma grava a decisão da revisão, se houver, e o "manter sem agenda", se a consulta estiver na proposta.
- **Banco (0121):** `fir_app` ganha `SELECT` das colunas que a tela usa (sem `escolha_id`) e `UPDATE` só de `decisao`, `decidida_em`, `decidida_por`; nada em `escolhas_erradas_do_medx`. Um gatilho torna a decisão final. `compromissos_externos` ganha `mantido_sem_agenda_em`/`_por` (FK para a pessoa da clínica; só com `filtro_mudou`). A conciliação apaga a decisão quando a consulta volta ao filtro. A guarda confere os privilégios de todo papel e a RLS forçada.
- **A trava da agenda:** as decisões tomam o `FOR UPDATE` da linha da agenda que a conciliação toma, antes da tarefa.
- **Nada que não pode:** nenhuma rota devolve setor (nome ou id), id do MedX, impressão, escolha, o motivo do Operador ou dado de outra clínica (o teste procura cada um no corpo). Nenhum campo monetário. Sem `@DadoSensivel`, como `GET /v1/tarefas`: nome, dia e hora que o cartão já mostra.
- **Provas:** `agenda/revisao-da-agenda.e2e.test.ts`, 10 testes, HTTP da API, Postgres real, MedX falso: sessão de outra clínica vê lista vazia e recebe 404 ao decidir; sem `config`, 403; excluir não recria em três leituras; manter libera a posse e a outra clínica cria o cartão; a exclusão de sempre recusa quem não pode; a decisão final no banco; `fir_app` não lê a escolha nem o motivo. 9 mutações, cada uma derrubou pelo menos um teste: `mantido` fora da condição, decisão sem liberar a posse, excluir sem o caminho de sempre, sem `@Exige`, a conciliação sem apagar a decisão, decisão trocável, revisão sem gravar, manter da revisão sem resolver a proposta, lista sem o filtro da decisão.
- **Fora do T6a:** a tela (T6, `apps/web`).

## T6 — Tela de Integrações e documentação

**Tela**
- [x] A tela segue o protótipo v2 aprovado, sem o modo "pelos profissionais":
  - [x] qual clínica do MedX, em escolha única, com as tomadas bloqueadas;
  - [x] setor com sugestão pelo nome;
  - [x] avisos;
  - [x] "Trocar a chave da conta";
  - [x] autorização do titular;
  - [x] aviso de revogação.
- [x] A sugestão de setor fica em `packages/domain`, com testes de acentos, maiúsculas e de nenhum ou dois candidatos.
- [x] Os Indicadores mostram a unidade e desde quando ela vale, junto do selo "lido do MedX".

**Documentação**
- [x] Ajuda e Manual (a parte da clínica; o painel do Operador não tem Ajuda embutida).
- [x] Alertas da R10.1 no servidor (T6c): tabela `alertas_do_medx` (0122) e `GET .../alertas`, `PUT .../alertas/:id/visto`. A tela do painel veio no T6d.

**Notas da implementação (T6, tela e domínio, 2026-11-25)**
- **Arquivos:** `apps/web/src/app/gestao/clinicas/[id]/integracoes/page.tsx` (ordem nova: 1 termo, 2 chave, 3 teste, 4 qual clínica do MedX, 5 setor, 6 autorização do titular, 7 o que liga, 8 status de cancelado, leituras), `escolha-do-medx.tsx` (passos 4–6 e "Marcar escolha como errada"), `escolha.ts` + `escolha.test.ts` (decisões da tela, testadas sem Testing Library); `packages/domain/src/sugestao-de-setor.ts` + teste (fast-check; duas mutações conferidas); `apps/web/src/lib/unidade-do-medx.ts` + teste (o dia no fuso da clínica).
- **Unidade e setor num `PUT` só.** O servidor apaga o instantâneo quando a escolha é gravada (R9): gravar a unidade e depois o setor exigiria outro teste. A sugestão só pré-seleciona o setor (e só se a pessoa ainda não escolheu um); grava o botão "Gravar a escolha de X".
- **Troca:** a tela pede quem confirmou pelo titular e o dia quando a escolha muda (inclusive tirar um dos dois); o aviso das metas (NG-4) aparece antes de gravar quando a unidade muda de uma para outra, e o toast traz o `avisoDasMetas` do servidor depois.
- **"Marcar escolha como errada"** aparece logo depois de uma troca, para a `escolhaAnterior` da resposta, com o número de cartões abertos. O contrato não lista escolhas anteriores, então depois de sair da tela não há como marcá-las por aqui.
- **"Trocar a chave da conta"** aparece quando há sinal de conta (escolha, autorização ou `contaNoGrupo`); o caminho antigo virou "Colar a chave de outra conta". O aviso de revogação usa a frase `contaNoGrupo` do servidor + "Revogar o token no MedX desliga todas elas e esta. Remover aqui desliga só esta." A frase exata da R7 ("desliga as três") precisa da lista de nomes, que o contrato não traz.
- **Selo "lido do MedX":** Painel (`ConferenciaMedx.unidadeDoMedx`) e a meta da Visão do mês (`PercentualDaMeta.unidadeDoMedx`, com o `fuso` da clínica vindo do `page.tsx`).
- **Medido em 390 px**, claro e escuro manual, com a API simulada: `scrollWidth = 390` nos quatro casos.

## T6c — Fechamento do servidor: permissão do balcão, revogação, escolhas anteriores, alertas (R5, R7, R10.1)

- [x] As rotas do balcão (`/v1/agenda-externa/cartoes-em-revisao` e `/fora-do-filtro`) passam de `@Exige('config')` para `@Exige('jornada')`: "a recepção recebe a proposta", e o perfil Recepção (`pf_rec`) tem `jornada`, não `config`. Excluir continua sob a autorização de exclusão de sempre.
- [x] `t.clinica_id = ce.clinica_id` no `UPDATE ... FROM tarefas` do "manter".
- [x] `IntegracaoNoPainel.temConta` e `clinicasDaConta` (o aviso de revogação da R7).
- [x] `GET .../integracoes/escolhas-anteriores` (LG-7), `@SoOperador`.
- [x] Alertas ao Operador (R10.1): tabela `alertas_do_medx`, `GET .../integracoes/alertas`, `PUT .../integracoes/alertas/:alertaId/visto`; retenção em `docs/compliance/retencao.md`.

**Notas da implementação (T6c, 2026-11-25)** — migration `0122_alertas_e_escolhas_anteriores_do_medx.sql`; `integracoes/medx/alertas-do-medx.ts` (novo); `integracoes-no-painel.service.ts` e `.controller.ts`; `teste-de-conexao.ts`, `medx/agenda-do-medx.ts`, `medx/faturamento-do-medx.ts`, `medx/retencao-do-medx.ts`; contratos em `packages/contracts/src/integracoes.ts`. Testes: `integracoes/alertas-e-escolhas-anteriores.e2e.test.ts` (7, HTTP da API com a sessão do painel, Postgres real, MedX falso), `agenda/revisao-da-agenda.e2e.test.ts` (ajustado), uma asserção nova em `agenda-por-setor.e2e.test.ts` e em `faturamento-por-unidade.e2e.test.ts`. 18 mutações, 14 no código e 4 no banco (a função e o gatilho redefinidos no Postgres local e restaurados); todas derrubaram ao menos um teste.

- **Permissão.** No teste, `juliana` (Recepção: `jornada`, sem `tarefas.equipe`) lista e mantém, e recebe 403 ao excluir um cartão que não solicitou (a exclusão de sempre); `gil` (só `config`) recebe 403 em toda rota.
- **`clinicasDaConta`** sai da MESMA chamada a `conta_do_medx_admissivel()` que já dava `contaNoGrupo`: nomes só quando a conta é admissível. A clínica pausada por "Trocar a chave da conta" (`outra_chave`) recebe `[]`; a de outro grupo, também (testado). `temConta` é `conta_do_medx_id IS NOT NULL`.
- **Escolhas anteriores.** A função `escolhas_anteriores_do_medx()` (SECURITY DEFINER, só `fir_painel`, filtro de clínica escrito) lista as escolhas de `escolhas_inativas_do_medx` e de `escolhas_erradas_do_medx` desta clínica, nunca a ativa. Os nomes **vêm da trilha** e não de uma cópia nova: a escolha que sai não guarda o nome (R10 manda apagar), e a trilha das escolhas já o guarda por contrato + 5 anos. Como a trilha de UPDATE só tem o que mudou, o nome de cada lado é o do último registro, até o nascimento da escolha, em que a coluna aparece (testado com a troca só do setor). `ativaDe` = `escolhida_em` do nascimento; `ativaAte` = `inativa_desde`, ou o instante da trilha em que ela saiu. A lista dura o que dura `escolhas_inativas_do_medx` (90 dias) mais as marcadas.
- **Alertas.** Não havia mecanismo de alerta no painel do Operador (`tarefas_internas` é da carteira comercial, com outro papel; `ultimo_erro` é sobrescrito e o balcão o lê). A tabela nova guarda só o tipo do catálogo e os instantes, e a frase fixa mora em `MENSAGENS_DOS_ALERTAS_DO_MEDX`. É **um alerta aberto por clínica e tipo**: o evento que se repete soma `ocorrencias` e move `ultimaEm`, então a rodada que aborta a cada poucos minutos não cria uma linha por rodada. Depois de visto, a próxima ocorrência abre outro alerta.
  - Onde nasce cada tipo: `rodada_fora_do_filtro` na rodada da agenda (transação própria, porque a rodada lança antes de gravar) e na do faturamento (na transação que grava o erro); `troca_de_escolha` e `chave_da_conta_trocada` no painel; `conta_ambigua`, `mudanca_de_conta` (só depois que a conta nova foi gravada, não na recusa que volta ao SAVEPOINT) e `conta_em_clinica_nova` no teste de conexão. Os `console.warn` com o id ficam (são o log do SRE).
  - **Fora do catálogo, de propósito:** "o teste caiu em outra conta" é recusa (a conta não muda, R1 passo 4) e já aparece em `ultimo_erro`; "a escolha saiu" e "conta não admissível na rodada" também ficam só no `ultimo_erro` e no log. Entram com uma migration nova se o Operador pedir.
  - **Sem trilha de banco, por decisão** (`ENTIDADES_SEM_TRILHA_POR_DECISAO`): sem dado pessoal, e cada repetição reescreve a linha. Quem viu fica em `visto_por` e na trilha do painel.
  - **Retenção:** o job diário `retencao-do-medx` apaga os vistos há mais de 90 dias. Um gatilho recusa apagar o aberto ou o visto recente, para qualquer papel (uma policy só de DELETE não passa no `isolamento-de-clinica.test.ts`, que exige USING e WITH CHECK pela clínica em toda policy).
  - Privilégios: `fir_integracoes` SELECT, INSERT, UPDATE (`ultima_em`, `ocorrencias`) e DELETE; `fir_painel` SELECT, INSERT, UPDATE (`ultima_em`, `ocorrencias`, `visto_em`, `visto_por`); `fir_app` nada. Uma guarda pós-migration confere.
- **Rotas novas** (`@SoOperador`, `v1/superadmin/clinicas/:clinicaId/integracoes`), as duas GET classificadas em `financeiro/rotas-de-conferencia.ts`.
- **Fora do T6c:** as telas (`apps/web`). O fixture `integracao(...)` de `apps/web/src/app/gestao/clinicas/[id]/integracoes/escolha.test.ts` precisa dos dois campos novos (`temConta`, `clinicasDaConta`); sem eles, o `typecheck` do web falha.

## T6d — As telas do fechamento: painel (R7, LG-7, R10.1) e balcão (R5 LG-7, NG-7 b)

- [x] O fixture `integracao(...)` de `escolha.test.ts` com `temConta` e `clinicasDaConta` (o `typecheck` do web voltou a verde).
- [x] "Trocar a chave da conta" segue `temConta` do servidor (o palpite pela escolha/autorização/`contaNoGrupo` saiu).
- [x] Aviso de revogação com a frase exata da R7, montado de `clinicasDaConta`.
- [x] "Escolhas anteriores", recolhida, com "Marcar como errada" e a data das já marcadas.
- [x] Alertas do MedX não vistos no topo de Integrações, com "Visto"; os vistos recolhidos.
- [x] Balcão: "Saíram do filtro da agenda (N)" e "Cartões para revisar (N)" em Hoje e na Jornada do paciente, só com `jornada`.
- [x] Ajuda (1 pergunta) e Manual (1 parágrafo), contagens dos testes de conteúdo atualizadas.

**Notas da implementação (T6d, 2026-11-25)**

- **Arquivos:** `apps/web/src/app/gestao/clinicas/[id]/integracoes/` — `escolha.ts` (`podeTrocarChaveDaConta`, `avisoDeRevogacao(clinicasDaConta)`, `emLista`, `rotuloDaEscolhaAnterior`, `alertasAbertos`, `repeticoesDoAlerta`) e `escolha.test.ts`; `alertas-e-anteriores.tsx` (novo); `page.tsx` e `escolha-do-medx.tsx` (a marcação logo depois da troca relê a lista de anteriores). Balcão: `apps/web/src/lib/revisao-da-agenda.ts` + teste; `apps/web/src/components/jornada/revisao-da-agenda.tsx` + teste (render de verdade, `renderToStaticMarkup`); `tela-hoje.tsx`, `app/(app)/hoje/page.tsx` (`podeJornada`), `tela-jornada.tsx` (com `Toast`); `conteudo/ajuda.ts`, `manual.ts`, `conteudo.test.ts`, `busca.test.ts`; o mock de `useDados` em `link-do-nome-pela-permissao.test.ts` responde às duas rotas novas.
- **R7:** "Esta chave também é usada em X e Y. Revogar no MedX desliga as três. Remover aqui desliga só esta." O número é a lista mais esta, por extenso no feminino até dez, algarismos acima. Com `[]`, a frase simples de antes.
- **Onde fica o balcão:** em **Hoje**, logo depois de Recontatar (mesma natureza: cartões que pedem decisão), e no topo da **Jornada do paciente**. Vazias, as listas não desenham nada; carregando, também nada (para não piscar um bloco vazio); erro, a mensagem e "Tentar de novo". O cartão que está nas duas listas aparece **só na revisão** (o servidor grava uma decisão por cartão, T6a). Ações: "Manter sem agenda"/"Excluir" e "Manter"/"Excluir"; excluir usa a `ConfirmarExclusao` de sempre (a prévia de pagamento e o motivo do Suporte); manter, na sessão do Suporte, pede o motivo antes. 403 e qualquer recusa mostram a mensagem do servidor na linha. Sem setor, id do MedX ou outra clínica (o teste procura "setor" no HTML).
- **Alertas:** os não vistos no topo, com a primeira e a última vez e "aconteceu N vezes" quando repetiu; "Visto" troca o alerta em memória pela resposta do servidor. Os alertas e as escolhas anteriores são relidos quando o estado, o teste, a chave ou a escolha mudam.
- **Fora do T6d:** o indicador discreto na lista de clínicas do painel — não há padrão de sinalização lá, e `ClinicaNaLista` não traz contagem de alertas (precisaria de um campo novo no contrato e no `GET /v1/superadmin/clinicas`, não um pedido por clínica). `CONTEXT.md` (linha "Saíram do filtro da agenda") ainda diz "com `config`"; desde o T6c é `jornada` — fora da minha propriedade.
- **Medido em 390 px** com a API simulada (servidor falso + `next dev`), claro e escuro manual: `scrollWidth = 390` em Hoje, Jornada e Integrações, nos dois temas.

## Depois do deploy, com as chaves reais (sem paciente)

- **C.0, a calibração do spec, passos 1 a 4.**
- **Se a calibração mostrar que `UnidadeId` ou `SetorId` não filtra, o spec volta ao gate antes de ligar.**
