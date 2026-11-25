# Spec — MedX por grupo: uma conta do MedX de um titular, usada em várias clínicas

**Status:** aprovado no gate de risco · 2026-11-24 · fluxo aprovado pelo dono no protótipo (vídeo `prototipo-medx-por-grupo`). A v1 foi reprovada com 22 bloqueios e a conferência da v2 achou mais 11; esta versão incorpora todos. Os pareceres estão em [`-gate-appsec.md`](medx-o-que-e-desta-clinica-gate-appsec.md) (SG-n), [`-gate-lgpd.md`](medx-o-que-e-desta-clinica-gate-lgpd.md) (LG-n) e [`-gate-numeros.md`](medx-o-que-e-desta-clinica-gate-numeros.md) (NG-n).

**Origem:**
- Pedidos da Marília em 24/11: duas chaves recusadas em produção, e o áudio "não consigo selecionar qual que a gente quer usar".
- Regra do dono em 24/11: quem tem várias clínicas fica num grupo do FIR, a chave do MedX é dele, e em cada clínica do FIR se escolhe **uma** clínica do MedX. **O financeiro não pode duplicar.**

**Altera** o spec [`integracao-medx.md`](integracao-medx.md) nos seguintes pontos:
- A.0, o termo;
- A.3, as unidades;
- A.4, o teste;
- B.0, a lista branca;
- S-6, uma credencial, uma clínica;
- E.6, a retenção;
- o item fora de escopo "Filtro por unidade".

**Mantém** a ADR [2026-11-24](../adr/2026-11-24-unidades-do-medx-com-documentos-diferentes.md): documento diferente não recusa. Vira ADR nova ao ser aceito.

## Problema

A pessoa que contrata a Firmare pode ter várias clínicas. No FIR, cada uma é uma clínica, e elas ficam juntas num `Grupo` da carteira. No MedX, elas são **unidades** de **uma conta só**, e qualquer Token pessoal dessa conta enxerga a conta inteira.

Hoje:
- **A mesma chave é recusada na segunda clínica**, pela S-6.
- **Se fosse aceita, tudo duplicaria.** A leitura não filtra nada: a agenda viria de todas as clínicas, e o faturamento somaria todas.
- **O MedX não separa a agenda por unidade.** O agendamento traz `setor` e `profissional`. Só o financeiro filtra por `UnidadeId`.
- **Desde a ADR de 24/11, uma conta com várias unidades liga e lê a agenda inteira.** Este spec fecha esse buraco.

## O que a Marília quer, e o que nós queremos

| Ela pediu | Fonte |
|---|---|
| A recepção lança só no MedX e o FIR cria o cartão | Backlog final, Entrega 2 |
| Pagamentos do MedX só para os indicadores | Backlog, pergunta 5; D2 |
| Escolher qual clínica é, ao ligar | Áudio de 24/11 |
| Não criar outro usuário no MedX | ADR 2026-11-17 |

| Nós queremos | Como |
|---|---|
| A conta do MedX só vale nas clínicas de um mesmo grupo | R1 a R3, regra no banco |
| Uma clínica do MedX por clínica do FIR | R4 |
| Nada conta duas vezes: nem cartão, nem pagamento | R4, R5, R6 |
| O financeiro do FIR não muda | O faturamento do MedX fica só nos Indicadores (D2, regra 3) |
| Ler só o necessário | Filtro na origem, conferido no que volta (R5, R6) |
| O titular da conta autoriza cada clínica | O termo (R7) |

## Vocabulário (entra no `CONTEXT.md` antes do código)

- **Conta do MedX.** O conjunto de unidades que um Token pessoal alcança. O MedX não devolve id de conta: o `id` do `usuario-atual` é do **usuário**, não da conta (SG-1). O FIR identifica a conta pelas **impressões das unidades** (R1), e guarda isso numa linha própria, `contas_do_medx`.
- **Unidade do MedX.** Cada item de `/financas/unidades`. Na tela aparece como "clínica do MedX".
- **Setor da agenda.** Cada item de `/agenda/setores`.
- **Grupo que conta para a chave.** Um `Grupo` com `ativo AND NOT padrao AND NOT arquivo` (colunas `grupos.padrao`, da 0067, e `grupos.arquivo`, da 0068; o grupo Firmare e o de arquivo não contam), com participação ativa (`ate IS NULL`).
- **Titular da conta do MedX.** Quem responde pela conta. O spec **não** usa "parceiro", que no glossário é outra coisa.
- **Grupo não é sinônimo de mesma controladora** (ADR 0017 §1). O grupo **restringe** onde a conta pode ser usada. Quem **autoriza** é o titular, no termo de cada clínica (R7).

## O fluxo (protótipo aprovado; muda só o que está marcado como "v2")

Painel interno › Clínicas › a clínica › *Integrações*. Só o Operador vê esta tela.

1. **Termo.**
   - O termo da clínica passa a registrar quem é o **titular da conta do MedX** (R7). *(v2)*
2. **Chave do MedX.**
   - A pessoa cola o token e guarda.
   - A checagem da conta acontece no teste (passo 3), porque só ele conhece as unidades.
3. **Testar conexão.**
   - O teste lê o usuário, as unidades e os setores, e mostra quantos de cada.
   - Com a conta já ligada em outras clínicas, há dois resultados possíveis:
     - **Clínicas do mesmo grupo:** "Esta conta do MedX já é usada em Clínica X, do mesmo grupo." Para ligar aqui, o termo precisa registrar a autorização do titular.
     - **Qualquer outro caso:** a recusa é **uma mensagem só**: "Esta conta do MedX não pode ser usada nesta clínica." Ela não diz por quê nem onde a conta está (SG-4).
   - Se a conta já está ligada com **outro token**: "Esta conta do MedX já está ligada com outra chave. Use a mesma chave, ou troque a chave em todas as clínicas da conta." *(v2, SG-1)*
4. **Qual clínica do MedX é esta?**
   - É uma escolha única, com nome e cidade.
   - A razão social aparece só quando o nome não bastar para distinguir duas unidades (LG R-4). O documento nunca aparece.
   - A unidade escolhida por outra clínica do grupo aparece bloqueada, com "Já é da Clínica X".
5. **Setor da agenda.** *(v2: só setor)*
   - O FIR sugere o setor cujo nome contém o nome da unidade escolhida.
   - Se encontrar mais de um ou nenhum, não sugere nada e pede para escolher.
   - A sugestão nunca liga sozinha: a Marília confirma.
6. **O que liga.**
   - Agenda exige setor escolhido e termo completo.
   - Faturamento exige unidade escolhida e termo completo.
   - Trocar a unidade avisa: "As metas medidas pelo MedX serão recalculadas com [unidade]. Meses anteriores podem mudar." (NG-4)

**O modo "pelos profissionais" sai desta entrega.** O protótipo o mostrava como caminho 2. Os três pareceres apontam que ele vaza a agenda de outra clínica: um profissional que atende em dois setores traz os pacientes do outro setor (LG-3, SG-8). Ele só volta se a calibração mostrar uma conta real sem setor por clínica, e aí com spec própria.

## Regras

### R1. A conta do MedX e a sua identidade (SG-1, NG-1)

**Impressão de cada unidade.** No teste de conexão, o worker calcula, para cada unidade alcançada:

`impressao_da_unidade = HMAC(pepper próprio, "fir:integracoes:unidade" ‖ provedor ‖ unidade.id ‖ dígitos do documento)`

- O documento entra **só** no HMAC e nunca é gravado.
- Unidade sem documento: o `id` entra junto com a marca "sem documento".

**Conta do MedX.**
- Duas integrações são **da mesma conta** quando os conjuntos de impressões se cruzam (interseção não vazia).
- O FIR grava essa identidade em duas tabelas (SG-9):
  - **`contas_do_medx`**, só com `id uuid`;
  - **`impressoes_da_conta_do_medx`**, com `(impressao_da_unidade PRIMARY KEY, conta_do_medx_id)`. A PRIMARY KEY global garante que uma impressão pertence a uma conta só.
- A integração da clínica aponta para a conta (`conta_do_medx_id`).
- **A mesma `impressao_da_chave` aponta sempre para a mesma conta** (NG-1-v2).
- **Cada teste verde junta à conta todas as impressões que viu.** Uma unidade cujo documento mudou no MedX ganha impressão nova, mas continua na mesma conta.
- **Corrida na criação da conta (SG-9).**
  - Procurar ou criar a conta passa por **`resolver_conta_do_medx(impressoes)`**, `SECURITY DEFINER`.
  - Antes de ler, ela toma `pg_advisory_xact_lock` sobre **cada impressão, em ordem crescente**.
  - Dois testes simultâneos da mesma conta, em clínicas de grupos diferentes, dão uma conta e uma recusa, nunca duas contas.
- **Impressões de duas contas diferentes.** Se o teste encontrar impressões que já pertencem a duas contas, elas **não** se fundem sozinhas. A integração fica `recusada`, com o alerta "Conta do MedX ambígua", para o Operador resolver.
- **Acesso às duas tabelas.** Elas são **entre clínicas** e não têm `clinica_id`. Por isso:
  - têm `ENABLE` e `FORCE ROW LEVEL SECURITY` **sem policy**;
  - nenhum papel da aplicação tem GRANT;
  - o acesso é só pelas funções `SECURITY DEFINER` da R3, com guarda pós-migration;
  - as impressões entram na denylist da trilha;
  - a exceção à regra 19 vira ADR.

**Uma conta, uma chave (SG final 2).**
- `contas_do_medx.impressao_da_chave_vigente` guarda a chave da conta.
  - Ela só muda por "Trocar a chave da conta", sob a trava da conta.
  - O gatilho da R3 recusa toda integração com impressão de chave diferente da vigente.
- A **pausa** das outras clínicas durante a troca é **derivada**: a integração com chave diferente da vigente não é admissível, e o worker não lê. A API não escreve nas linhas das outras clínicas.
- O `UPDATE` do segredo por `fir_integracoes` só passa com a impressão vigente.
- Um token de outro usuário, ou um token novo, só entra pela ação **"Trocar a chave da conta"** (SG-10):
  1. A API sela a chave nova **só na clínica onde ela foi colada**. As outras clínicas da conta **pausam** até a propagação terminar.
  2. Depois de um teste verde que caia **na mesma** `contas_do_medx`, o worker sela a chave de novo para cada clínica da conta, com o AAD dela.
     - Cada selagem roda no `comoIntegracoes` da clínica, passa pelos gatilhos e gera trilha.
     - Isso exige um GRANT novo: `UPDATE` das colunas do segredo para `fir_integracoes`.
  3. O worker chama `esquecer` da sessão do MedX em todas as clínicas da conta (SG R-6).
  4. Se o teste cair em outra conta, nada é propagado. A clínica onde a chave foi colada fica `recusada`.
- **A escolha sobrevive à troca de chave** se o teste da chave nova cair na mesma conta e a impressão da unidade escolhida estiver entre as vistas. Caso contrário, a escolha é apagada e a integração pausa. Isso substitui a frase da R4.

**Nomes.** `conta_externa_id` passa a se chamar `usuario_externo_id` no spec e no código novo. O nome antigo induziu à premissa errada.

### R2. Onde a conta pode ser usada (SG-2, LG-1)

Seja C o conjunto das clínicas com integração na mesma conta, já contando a clínica nova. A conta é **admissível** se:

- `|C| = 1`; **ou**
- existe **exatamente um** grupo G que conta para a chave tal que:
  - toda clínica de C participa de G; e
  - nenhuma clínica de C participa de outro grupo que conta.

Consequências da regra:
- Clínica sem grupo, ou em dois grupos que contam, **não divide a conta com ninguém**, nos dois sentidos.
- Admissível **não é autorizado**. Ligar uma segunda clínica em diante exige o termo completo (R7).

### R3. A regra vive no banco (SG-3, SG-4)

**Gatilhos de escrita.**
- Toda escrita que muda a conta, a chave ou a escolha (unidade, setor) passa por um gatilho `BEFORE INSERT OR UPDATE`, `SECURITY DEFINER`, com `search_path = pg_catalog, public, pg_temp`.
- O gatilho fica em `integracoes_da_clinica` e nas tabelas de escolha. Ele:
  - toma `pg_advisory_xact_lock` sobre o id da conta (`contas_do_medx.id`), depois de a `resolver_conta_do_medx` ter tomado as travas das impressões (R1);
  - aplica R2;
  - vale para o painel, para o worker e para SQL manual.
- Quando uma mudança afeta mais de uma conta, as travas são tomadas em **ordem crescente de id**.
- A trilha gravada pelo gatilho é a **da clínica afetada**, com o ator de quem agiu.

**Mudança de grupo.**
- Há gatilhos `AFTER INSERT OR UPDATE` em `participacao_clinica_grupo` e `AFTER UPDATE OF ativo` em `grupos`.
- Eles tomam as mesmas travas e reavaliam R2 para cada conta das clínicas afetadas.
- Para toda integração que deixar de ser admissível, **na mesma transação** da mudança de grupo:
  - o segredo e a impressão da chave ficam `NULL`;
  - `verificacao` vira `'sem_chave'`;
  - agenda e faturamento são desligados;
  - a escolha (unidade, setor) é apagada e a exclusividade é liberada;
  - a **autorização do titular** desta clínica é invalidada (SG final 4). Se a chave da mesma conta for colada de novo depois, ela volta ao mesmo `conta_do_medx_id`, mas não pode ligar com a autorização antiga;
  - as posses de agendamento da clínica são liberadas;
  - `ultimo_erro` recebe, do catálogo, "A clínica saiu do grupo da conta do MedX";
  - a mudança vai para a trilha.
- Os casos cobertos são três: **entrar** num segundo grupo que conta, sair do grupo e o grupo ser desativado.

**Funções de consulta.**
- **`conta_do_medx_admissivel()`**, `SECURITY DEFINER`:
  - não recebe parâmetro de clínica; a clínica vem de `app_clinica_id()`;
  - devolve `{ admissivel, motivo, clinicas_do_mesmo_grupo text[] }`;
  - `motivo` tem **um valor só** para todos os casos de recusa;
  - os nomes de clínicas só saem quando `admissivel` é verdadeiro.
- **`unidades_tomadas_na_conta()`**:
  - devolve `{ unidade_externa_id, clinica_nome }`, só de clínicas de C;
  - fora disso, a unidade aparece como "indisponível", sem nome.

- **`resolver_conta_do_medx(impressoes)`** (R1).
- **`clinicas_da_conta()`** (SG final 3): devolve só os ids das clínicas da conta da clínica corrente, para a propagação da chave (SG-10). Sem ela, o único caminho do worker seria o `semIsolamentoDeClinica`.

**Permissões.**
- As quatro funções têm `REVOKE ALL FROM PUBLIC`.
- `EXECUTE`:
  - `conta_do_medx_admissivel()`: `fir_painel` e `fir_integracoes`;
  - `unidades_tomadas_na_conta()`: só `fir_painel`;
  - `resolver_conta_do_medx` e `clinicas_da_conta`: só `fir_integracoes`.
- Uma guarda pós-migration falha se:
  - `fir_app` tiver `EXECUTE` em alguma delas;
  - algum papel da aplicação tiver GRANT em `contas_do_medx` ou `impressoes_da_conta_do_medx`.
- `semIsolamentoDeClinica` **não** entra no módulo `integracoes`. Um teste de arquitetura garante isso.

**Leitura falha fechada.**
- No início de cada rodada de agenda e de faturamento, o worker chama `conta_do_medx_admissivel()` dentro de `comoIntegracoes(clinicaId)`.
- Se o resultado for "não admissível", a rodada aborta sem abrir a chave.

**Erros de unicidade.**
- O erro `23505` de UNIQUE entre clínicas é traduzido **pelo nome da constraint**.
- O `detail` desse erro nunca vai para log.

### R4. Uma clínica do MedX por clínica do FIR (SG-6, NG-1)

**O que é gravado na escolha.**
- Grava:
  - `unidade_externa_id bigint` (id com sinal: negativo é válido);
  - nome e cidade, para a tela;
  - `impressao_da_unidade`, **copiada do instantâneo** e nunca recalculada de dado vindo do cliente.
- Não grava o documento.

**Exclusividade.** Há dois índices para a unidade, e os dois valem nas escolhas ativas:
- **UNIQUE global `(provedor, impressao_da_unidade)`.** Protege o dinheiro mesmo que a R1 falhe.
- **UNIQUE `(conta_do_medx_id, unidade_externa_id)`** (NG-1-v2). Protege quando o documento da unidade muda no MedX.

O setor é exclusivo por `(conta_do_medx_id, setor_id)`.

**A rodada de faturamento confere a unidade antes de ler.**
- No início da rodada, o worker lê `/financas/unidades`, que é só catálogo, e confere que a impressão da unidade escolhida ainda é a mesma.
- Se mudou, ele junta a impressão nova à conta (R1) e **pausa** com "Confira qual clínica do MedX é esta".
- Entre a mudança do documento no MedX e a rodada seguinte, sobra uma janela de até 1 hora em que o mesmo pagamento pode contar em duas clínicas. A R6 registra isso, ao lado do A-1.

**Validação do id escolhido.**
- O servidor só aceita unidade ou setor que esteja no **instantâneo do último teste verde da chave atual** (R9). Fora disso, devolve 422 com mensagem fixa.

**Troca.**
- Trocar a unidade ou o setor é permitido.
- Trocar de chave: ver R1 ("A escolha sobrevive à troca de chave").

### R5. Agenda: só o setor escolhido, conferido no que volta (SG-7, SG-8, LG-2, LG-7, NG-7)

**Como a leitura pede.**
- A leitura pede `/agenda/agendamentos/detalhes?SetorId=<setor>`.
- Só `SetorId` inteiro: **nunca** o parâmetro `Setor`, que é texto.
- `IncluirContato` não é enviado.

**O que se lê de setor e profissional (altera a B.0).**
- Do `setor` e do `profissional`, o schema da borda aceita **só o `id`**. O resto é descartado (`strip`).
- Esses ids são usados em memória para conferir o filtro. Não são persistidos e não vão para o job nem para o log.
- O nome nunca passa pelo schema.

**Conferência do filtro.**
- Todo agendamento da lista precisa ter `setor.id` igual ao setor escolhido.
- Um só fora do filtro **aborta a rodada inteira** como "contrato inválido". O log registra só a contagem.
- Ignorar o item não basta: ele prova que o filtro não foi aplicado.

**Um agendamento, uma clínica (SG-8 a, NG-7-v2).**
- Uma tabela de posse, `posse_de_agendamento_externo`, tem UNIQUE global sobre `HMAC(pepper, "fir:integracoes:agendamento" ‖ conta_do_medx_id ‖ id do agendamento no MedX)`.
  - A chave é calculada do **id cru** do MedX, mais a conta, **sem** a clínica.
  - Não é calculada do `uid_externo`, que já leva a clínica (`cofre-de-integracoes.ts:154`) e por isso nunca colidiria.
- Antes de criar o cartão, a clínica toma a posse. Se outra clínica já a tem, o agendamento é ignorado e contado no resumo como "já é de outra clínica".
- **Isolamento da tabela (regra 19, SG final 1).**
  - A tabela tem `clinica_id NOT NULL`, `ENABLE` e `FORCE ROW LEVEL SECURITY`, com policy por `app_clinica_id()`.
  - Só o **índice** UNIQUE cruza clínicas, como na 0092.
  - A posse é tomada com `INSERT ... ON CONFLICT DO NOTHING`. Quando nada é inserido, a posse é de outra clínica.
  - Cada liberação apaga só a linha da própria clínica.
  - O HMAC entra na denylist da trilha.
- **A posse é liberada:**
  - quando o agendamento vai para o setor de outra clínica (ver "Mudou no MedX"), na **mesma transação** que tira o cartão do fluxo;
  - quando o filtro da clínica muda (ver "Mudou no FIR"), na hora em que a recepção decide a proposta, ou quando a consulta passa, o que vier primeiro;
  - quando a escolha é apagada (saída do grupo, troca de conta).
- Nunca há cartão **ativo** nas duas clínicas: o cartão da clínica antiga está fora do fluxo, ou em proposta.

**Mudou no MedX (NG-7 a).**
- Situação: a confirmação por id devolve o agendamento com `setor.id` fora do filtro.
- O cartão **sai do fluxo de confirmação** desta clínica com o motivo "foi para outra clínica do MedX", e a posse é liberada.
- Ele não vai para Recontatar e não é apagado (regra 27). Conta como "saiu", nunca como "desmarcou".
- A lista branca de `AgendamentoPorId` passa a ter `setor.id`.

**Mudou no FIR (NG-7 b).** Quando o setor escolhido muda:
- os compromissos futuros fora do novo setor recebem `fora_do_filtro_em`;
- eles saem dos "conhecidos", não são confirmados por id e não entram no "sumiu";
- os cartões ficam;
- a recepção recebe a proposta "N consultas saíram do filtro da agenda" e decide o que fazer;
- a posse é liberada quando a recepção decide, ou quando a consulta passa. Até lá, a clínica que passou a ler esse setor não cria cartão para essas consultas.

**Qual escolha trouxe cada cartão (LG-7).**
- Cada escolha tem um `escolha_id`, que é a linha da trilha.
- `compromissos_externos` e o registro do ciclo (B.12) gravam o `escolha_id`. Nunca gravam o setor nem o profissional.
- O Operador pode marcar uma escolha como "errada". Os cartões **abertos** dela vão então para uma lista de revisão da clínica, que decide se exclui ou mantém.

**CHECK no banco.**
- `agenda_ligada` exige setor escolhido.
- O leitor também recusa ler sem filtro.

### R6. Faturamento: só a unidade escolhida, conferido no que volta (SG-7, NG-2 a NG-6)

**Leitura.**
- A leitura pede `/financas/lancamentos` com `UnidadeId = <escolhida>`.
- A lista branca do lançamento passa a ter `unidade.id`.
- **Todo** lançamento recebido precisa ter `unidade.id === escolhida`.
- Um só com outra unidade, ou sem unidade, aborta o ciclo, e nada é gravado.
- A unidade que vale é **a do lançamento**, não a da fatura.
- "Sem unidade" é `unidade` nulo ou ausente, e só isso.

**Linhas por escolha (NG-3, NG-8).**
- `leituras_de_faturamento_externo` e `historico_de_faturamento_externo` ganham `escolha_id` (a escolha da R5/LG-7) e `unidade_externa_id bigint`, este só para mostrar.
- A UNIQUE dessas linhas passa a ser `(clinica_id, provedor, escolha_id, dia)`.
- A linha é identificada pela **escolha**, e não pelo id da unidade, que se repete entre contas: a "unidade 1" da conta X não é a "unidade 1" da conta Y.
- As linhas de outra escolha **ficam**: não há DELETE, e voltar para a unidade antiga relê sob uma escolha nova.
- **Nenhuma leitura as usa.** `faturamentoLidoDoMedx` e a cobertura contam só a escolha **ativa agora**.

**Trocar de unidade ou de conta (NG-3, NG-4, NG-8).**
- `integracoes_da_clinica.faturamento_escolha_lida` funciona como `faturamento_fuso_lido`: se a escolha ativa é diferente da lida, a leitura é a completa.
- A primeira leitura depois da troca cobre desde **o dia mais antigo que a clínica já tem gravado**, de qualquer escolha, ou 13 meses, o que for mais antigo.
- A trava de leitura vazia compara só linhas **da mesma escolha**.
- A leitura guarda a escolha com que começou. Sob o advisory lock, confere se ela ainda é a ativa. Se não for, a leitura é "superada" e não grava nada, nem `faturamento_releitura_em`.
- Até a releitura terminar, o período fica como "leitura incompleta", e a meta medida pelo MedX fica `null`, nunca um percentual.
- **Trocar a unidade é correção de configuração.** Metas, KR e séries medidos pelo MedX passam a usar a unidade nova **em todos os meses**, inclusive os fechados.
  - A tela de confirmação avisa.
  - A trilha registra de → para.
  - Os Indicadores mostram, junto do selo "lido do MedX", a unidade e desde quando ela vale.

**Fora de todas as clínicas.**
- Lançamento sem unidade, e de unidade não escolhida, não entra em nenhuma clínica.
- O painel mostra "fora de todas as clínicas: N lançamentos", só a contagem, medida na calibração (NG-6).

**Pagamento que muda de unidade no MedX (NG A-1).**
- No mês corrente e no anterior, ele pode aparecer em duas clínicas, ou em nenhuma, por até 1 hora. No resto dos 13 meses, por até 1 dia.
- **Documento da unidade corrigido no MedX (NG-1-v2):** até a rodada seguinte, que pausa (R4), o mesmo pagamento pode contar em duas clínicas por até 1 hora.
- Depois de 13 meses ele fica na clínica antiga. Fica na clínica errada, mas nunca é contado duas vezes.
- Uma soma do grupo só junta clínicas cuja última leitura cobre o mesmo instante. Se não for assim, mostra o rótulo "leituras de horários diferentes".

**CHECK no banco.** `faturamento_ligado` exige unidade escolhida.

### R7. O termo da clínica (altera A.0; LG-1, SG-2.3)

**O que o termo passa a registrar.**
- **Titular da conta do MedX:** só o nome, sem documento.
- **Quem assinou pelo titular**, e quem assinou pela clínica quando não for a mesma pessoa.
- **Declaração:** o titular autoriza o uso da conta **nesta clínica**, restrito à unidade e ao setor escolhidos.
- **Versão do termo.**
- **Qual conta é autorizada (SG-11):** a autorização grava o `conta_do_medx_id` da integração no momento em que é registrada. O termo de cada clínica pode ser registrado antes da chave, mas a autorização do titular só depois do teste verde.

**Efeitos.**
- *Ligar agenda* e *Ligar faturamento* exigem esses campos, e o `conta_do_medx_id` da autorização precisa ser igual ao da integração. A CHECK da migration 0092 se estende a eles.
- Mudar de conta **invalida** a autorização. A integração desliga e pede a autorização de novo.
- Trocar a unidade ou o setor exige registrar na trilha a confirmação do titular (data e quem confirmou). Sem ela, a troca não é gravada.
- O que o termo registra, nas palavras da ADR 0017: **o titular da conta autorizou o uso nesta clínica e, quando a clínica é outra pessoa, ela também assinou.** O termo não afirma que a clínica "é do mesmo titular" (LG-1). Na segunda clínica em diante, registrá-lo é a confirmação explícita do Operador (SG-2.3). Por isso não criamos uma marca no grupo.

**Revogação (LG R-3).**
- A tela avisa: "Esta chave também é usada em Clínica X e Clínica Y. Revogar no MedX desliga as três. Remover aqui desliga só esta."
- O termo diz o mesmo.

### R8. A conta faz parte da identidade dos ids (LG-6, LG-8)

**O HMAC inclui a conta.**
- O HMAC dos ids externos (`cofre-de-integracoes.ts:154`) passa a incluir o **`conta_do_medx_id`** (uuid): `${clinicaId}:${provedor}:${contaDoMedxId}:${tipo}:${id}`.
- Duas contas diferentes nunca têm o mesmo uuid. Assim, o paciente 123 da conta nova não casa com o 123 da antiga, mesmo que a clínica volte a uma conta antiga depois de passar por outra.
- **"Trocar a chave da conta" não muda o `conta_do_medx_id`**: os vínculos continuam valendo.

**Quando a clínica muda de conta:**
- os vínculos de `pacientes_externos` da conta anterior são apagados;
- as linhas de `compromissos_externos` ficam, porque são a prova de não recriar o cartão, mas não casam com a conta nova.

**Supressão de quem pediu para sair (LG-8).**
- A supressão de hoje (0093) é só o HMAC do id do MedX. Esse id muda de uma conta para outra.
- E o caminho por telefone e nome (`porTelefoneOuNome`, `sincronizacao.ts:542`) não acha o paciente anonimizado.
- Por isso, **ao anonimizar a pedido**, a clínica passa a gravar também, como supressão:
  - `HMAC(pepper, "fir:supressao:telefone" ‖ telefone normalizado)`;
  - `HMAC(pepper, "fir:supressao:nome" ‖ nome normalizado)`.
- Antes de cadastrar um paciente vindo de qualquer agenda externa, a sincronização consulta essas supressões:
  - **telefone bate:** o compromisso é ignorado e contado como "suprimido";
  - **só o nome bate:** não cria o cartão e gera para a recepção a proposta "Conferir esta consulta", sem dizer que a pessoa pediu para sair. Uma homônima não some sem ninguém ver.
- Teste e2e: anonimizar a pedido na conta A; trocar para a conta B, com a mesma pessoa e outro id; ler três vezes. Esperado: zero pacientes e zero cartões.

### R9. O que o teste de conexão lê e grava (altera A.4; SG-5, LG-4)

| Rota do MedX | Para quê | Campos aceitos (`strip` no resto) |
|---|---|---|
| `GET /agenda/usuario-atual` | usuário (já lê) | `id`, `nome` |
| `GET /financas/unidades` | a lista "Qual clínica" e as impressões (R1) | `id`, `nome`, `municipio`, `uf`, `razaoSocial`; `documento` só em memória, para o HMAC |
| `GET /agenda/setores` | a lista de setores (novo) | `id`, `nome` |

**Campos proibidos.** Nunca `cnes`, endereço, `cep`, `smsDdd` nem `smsTelefone`.

**Onde as listas ficam.**
- O worker grava as listas no **instantâneo do catálogo**, a tabela `catalogo_do_teste`. Ele **nunca** as põe no retorno do job nem no Redis.
- A tabela:
  - tem `clinica_id NOT NULL`;
  - tem `ENABLE` e `FORCE ROW LEVEL SECURITY`, com policy por `app_clinica_id()`;
  - dá `SELECT` a `fir_painel` e `fir_integracoes`, e **nada** a `fir_app`;
  - fica fora da trilha (denylist).
- Cada linha guarda a `impressao_da_chave` do teste que a gerou.

**Quando o instantâneo é apagado.** No que vier primeiro:
- quando a escolha é gravada;
- no teste seguinte (ele substitui);
- 24 horas depois do teste;
- quando a chave sai.

**Quem apaga (LG-4).**
- O worker apaga os instantâneos com mais de 24 h no início de todo teste e de toda rodada.
- As rotas do painel só leem linhas com menos de 24 h.
- A `impressao_da_unidade` guardada no instantâneo entra na denylist da trilha.

**Tetos.**
- 500 itens por catálogo e um limite de páginas.
- Acima disso, recusa com mensagem do catálogo.
- Cursor repetido aborta (S-11).
- Os nomes passam por `nomeSeguro` (S-15).

**Escopos.** Alinhar com o `avaliarEscopos`:
- `financas:read` para unidades;
- `agenda:read` para setores;
- os já exigidos para agenda e faturamento.

**Limite por conta (SG R-1).** Testes e rodadas também têm limite por `conta_do_medx_id`, e as rodadas das clínicas da mesma conta são escalonadas no worker.

### R10. Retenção (altera E.6; LG-5). O T1 só fecha com estas linhas em `retencao.md`.

| Dado | Finalidade | Base legal | Prazo | Ação no fim |
|---|---|---|---|---|
| Unidade escolhida (id, nome, cidade, impressão) | Filtrar o faturamento e mostrar a escolha | Art. 7º, V | Até a troca, o desligamento ou a saída do grupo | Apagar e liberar a exclusividade |
| Setor escolhido (id, nome) | Filtrar a agenda | Art. 7º, V | Igual | Igual |
| `contas_do_medx` e `impressoes_da_conta_do_medx` | Identificar a conta (R1, R8) | Art. 7º, V | Enquanto houver integração na conta; depois, 90 dias | Apagar (job) |
| Posse de agendamento (`posse_de_agendamento_externo`) | Um agendamento, uma clínica | Art. 7º, V | Até a consulta passar, ou até a liberação | Apagar (job) |
| Supressão por telefone e nome (HMAC) | Não recadastrar quem pediu para sair | Art. 7º, II | Igual à supressão por id (0093) | Igual |
| Faturamento lido de escolha que não está mais ativa | Voltar à unidade antiga sem perder nada | Art. 7º, V (não é dado pessoal) | 90 dias depois de deixar de ser ativa | Apagar (job) |
| Linhas antigas, de antes do filtro (`escolha_id NULL`, R11) | Nenhuma: ninguém lê | — | 90 dias depois do deploy | Apagar (job) |
| `catalogo_do_teste` | Montar a tela de escolha | Art. 7º, V | 24 h, ou até a escolha ou o próximo teste | Apagar |
| Trilha das escolhas (de → para, com o nome, `escolha_id`) | Provar o que a clínica autorizou ler e quando | Art. 7º, II e V | Igual ao termo: contrato mais 5 anos | Manter |

**Ao sair do grupo (R3).**
- A escolha é apagada.
- O relógio de "+90 dias" de `pacientes_externos` começa a correr.
- Cartões e pacientes já criados ficam com a clínica, que é a controladora deles. Nada é copiado para outra clínica.
- As metas medidas pelo MedX dessa clínica ficam `null` ("faturamento do MedX desligado"), nunca 0%.

**Quem apaga (LG-5).**
- Um job de retenção do `worker-integracoes`, diário, apaga o que a tabela acima marca como "job". Nesta entrega, a retenção não fica como dívida.
- Isso inclui os vínculos de `pacientes_externos` ao fim dos +90 dias da saída do grupo, o gatilho da D-L4.

### R10.1. Alertas ao Operador (altera A.11; LG R-1)
- Rodada abortada por item fora do filtro.
- "Trocar a chave da conta".
- Troca de unidade ou de setor.
- Mudança de conta numa clínica.
- "Conta do MedX ambígua".
- A mesma conta ligada numa clínica nova.

### R11. Transição (o que já existe; SG-7.3, NG-5, LG R-7)

1. As linhas existentes de `leituras_de_faturamento_externo` e `historico_de_faturamento_externo` ficam com `escolha_id NULL`, o marcador "conta inteira, antes do filtro".
   - Ninguém lê essas linhas.
   - A migration registra no log a contagem por clínica.
   - O deploy confere que deu zero. Se não der, vai para o dono antes de ligar qualquer coisa.
2. **Linhas `medx` de `pacientes_externos` e `compromissos_externos` (LG-6).** A fórmula do HMAC muda (R8) e não volta atrás, então essas linhas deixariam de casar: cartão em dobro e supressão perdida.
   - O deploy confere que há zero linhas.
   - Se houver, vai para o dono antes do deploy. A recomendação é tratar a fórmula antiga como a de uma "conta 0" para essas linhas.
3. Toda integração ligada sem escolha é **desligada antes** de criar os CHECK, com `ultimo_erro` "Escolha qual clínica do MedX é esta" e registro na trilha.
4. A escolha automática só acontece quando:
   - a conta tem uma unidade e um setor;
   - a conta não está em nenhuma outra clínica;
   - o termo já tem os campos da R7.

   Ela passa pelos gatilhos da R3, vai para a trilha como "automática" e grava um `escolha_id`.
5. Hoje as duas chaves de produção estão recusadas e nenhuma integração está ligada. A conferir no deploy.

## Calibração C.0 (com as chaves reais, depois do deploy, sem paciente)

1. **Setores x clínicas:** os setores de cada conta têm o nome das clínicas? Isso decide se a sugestão acerta.
2. **O filtro por unidade:**
   - ler um mês de `lancamentos` **sem** `UnidadeId`, separar por `unidade.id` em memória e conferir que cada parte é exatamente o que volta com o `UnidadeId` daquela unidade (mesmos ids, mesmos centavos);
   - por amostra, comparar a `unidade` do lançamento com a da fatura;
   - se divergirem, o spec volta ao gate.
3. **Fora de todas as clínicas:**
   - contagem e total sem unidade, pelas mesmas regras da leitura (data do pagamento, só fatura, `valorOriginal`, arredondado por pagamento);
   - grava só quantidade e total;
   - o `/financas/resumo` serve só como ordem de grandeza (NG-6).
4. **O filtro por setor:** um mês com `SetorId`, conferindo `setor.id` em cada item.

## Fora de escopo

- Separar a agenda por profissionais (ver o fluxo).
- Várias unidades do MedX numa clínica do FIR.
- Escrever no MedX (D5).
- O filtro "Unidade" dos Indicadores (backlog 1.9 B).

## Testes

Os casos de abuso dos três pareceres viram testes:
- appsec, 1 a 13, sem os de profissionais;
- números, 1 a 17, sem os de A-3. O 11, do agendamento que muda de setor, continua valendo;
- os testes novos da conferência da v2:
  - SG-9: duas contas criadas ao mesmo tempo dão uma conta e uma recusa;
  - SG-10: a chave só se propaga depois de um teste verde na mesma conta;
  - SG-11: a autorização de outra conta não liga;
  - SG final: sair do grupo e voltar com a mesma chave não liga com a autorização antiga;
  - SG final: a troca de chave pausa as outras clínicas até a propagação, e uma segunda chave nunca entra;
  - SG final: a posse de agendamento é invisível para a sessão de outra clínica;
  - NG-1-v2: documento da unidade muda, e a rodada pausa;
  - NG-7-v2: posse do agendamento, a liberação e a clínica nova criando o cartão depois dela;
  - NG-8: unidade 1 da conta X e depois unidade 1 da conta Y força a leitura completa;
  - LG-8: anonimizado não é recadastrado na conta nova;
  - LG-2: `setor.nome` e `profissional.nome` não chegam ao cartão, ao log nem ao payload.

Os principais:

- **Domínio (fast-check):**
  - partição: para todo conjunto de unidades escolhidas, `Σ escolhidas = conta − sem unidade − não escolhidas`, em centavos arredondados por pagamento, incluindo `33.3350 / 66.6650 / 10.00`;
  - exclusividade: nenhum pagamento é contado por mais de uma clínica;
  - troca e volta de unidade;
  - sugestão de setor: acentos, maiúsculas, nenhum candidato, dois candidatos.
- **Banco (Postgres real):**
  - dois tokens da mesma conta com a mesma unidade: recusa;
  - outro grupo: recusa sem nome;
  - duas gravações concorrentes: exatamente uma passa;
  - sair do grupo, entrar num segundo grupo e desativar o grupo: segredo `NULL` na mesma transação;
  - `UPDATE` manual que quebra R2: o worker aborta;
  - `fir_app` sem `EXECUTE`;
  - os CHECK de ligar sem filtro e sem termo;
  - id fora do instantâneo: 422;
  - o instantâneo sem campos proibidos e invisível para a sessão da clínica;
  - geração: o paciente 123 da conta nova não casa com o da antiga;
  - migration da transição.
- **Leitor com transporte falso:**
  - MedX que ignora `SetorId` ou `UnidadeId`: aborta e não grava nada;
  - `unidade` nula, ausente ou negativa de outra unidade: aborta;
  - troca para unidade sem pagamento;
  - corrida na troca: "superada";
  - dias de mais de 13 meses depois da troca;
  - agendamento que muda de setor no MedX: sai do fluxo sem Recontatar;
  - troca de setor no FIR com 200 conhecidos: nenhuma confirmação gasta;
  - o mesmo agendamento não vira cartão em duas clínicas;
  - três leituras iguais: nada novo.
- **E2e:**
  - duas clínicas, duas unidades e um lançamento sem unidade: A + B = conta − sem unidade, pela resposta dos Indicadores;
  - meta de mês fechado antes e depois da troca: `null` entre a troca e a releitura;
  - nenhuma trilha, log, `ultimo_erro` ou `failedReason` contém impressão ou documento.

## Tickets (rascunho; o gate aprovou)

1. **T1 — Banco:**
   - `contas_do_medx`;
   - colunas da escolha;
   - `catalogo_do_teste`;
   - `unidade_externa_id` no faturamento;
   - geração no HMAC;
   - troca das UNIQUE da S-6;
   - gatilhos e funções da R3;
   - CHECK;
   - RLS e GRANT;
   - transição R11;
   - `retencao.md`.
2. **T2 — Teste de conexão:** impressões das unidades, conta, setores, instantâneo, tetos, mensagens da R1 e R2.
3. **T3 — Painel:**
   - rotas para escolher a unidade e o setor;
   - "Trocar a chave da conta";
   - termo com os campos da R7;
   - marcar escolha errada.
4. **T4 — Agenda:** filtro por setor, conferência, um agendamento por conta, "foi para outra clínica", `fora_do_filtro_em`, `escolha_id`.
5. **T5 — Faturamento:** filtro por unidade, conferência, linhas por unidade, troca de unidade, meta `null` durante a releitura.
6. **T6 — Tela:** *Integrações* conforme o protótipo, sem o modo profissionais; sugestão de setor no domínio; Ajuda; `CONTEXT.md`.
