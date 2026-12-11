/**
 * Apoio de FIXTURE: declarar o ator e desfazer uma clínica de teste.
 *
 * **Nenhum código de produção importa este arquivo**, e nada aqui tem
 * equivalente em produção — lá a clínica se desativa (`ativa = false`) e a
 * trilha dela continua sendo a resposta a "o que aconteceu aqui". O arquivo
 * mora em `src` porque dois pacotes precisam dele (`apps/api` e `teste`), e
 * duplicá-lo em cinco arquivos de teste é como a ordem de `DELETE` abaixo
 * fica errada em quatro deles.
 */
import type pg from 'pg'

/**
 * Declara o SISTEMA como ator da SESSÃO deste cliente.
 *
 * A trigger `registrar_auditoria` recusa toda escrita sem ator declarado, e
 * um cliente `pg` cru de fixture não passa por `BancoService.naClinica`. A
 * semente e o teste são, de fato, o sistema: não há pessoa autenticada por
 * trás de um `INSERT` de fixture, e inventar uma encheria a trilha de ação
 * humana que ninguém praticou.
 *
 * `set_config(…, false)` — escopo de SESSÃO, não de transação. É o certo aqui
 * e **errado** em `naClinica`: um cliente de fixture vive fora de transação e
 * precisa do ator em todo comando, enquanto uma conexão de pool que levasse o
 * ator para além da transação o emprestaria à requisição seguinte.
 */
export async function declararAtorSistema(cliente: pg.Client): Promise<void> {
  await cliente.query(`SELECT set_config('app.pessoa_id', 'sistema', false)`)
}

/**
 * Apaga as linhas de trilha de uma clínica de teste.
 *
 * Isto exige DESLIGAR a trigger de append-only — e precisar disso é a prova
 * de que ela funciona. Só o DONO da tabela consegue (`fir_migrate`), que é
 * exatamente o papel que o `REVOKE` não alcança e que a trigger existe para
 * alcançar.
 *
 * TUDO numa transação, e isto não é estética: `ALTER TABLE … DISABLE TRIGGER`
 * toma ACCESS EXCLUSIVE e o segura até o COMMIT. Em autocommit, dois arquivos
 * de teste rodando em paralelo interleavam (A desliga, B desliga, A apaga, A
 * religa, B apaga → B estoura em "append-only"), e o sintoma seria vermelho
 * alternado acusando um defeito que não existe. Com a transação, o segundo
 * espera no próprio `ALTER`.
 */
export async function apagarTrilhaDeTeste(cliente: pg.Client, clinicaId: string): Promise<void> {
  await cliente.query('BEGIN')
  try {
    await cliente.query('ALTER TABLE auditoria DISABLE TRIGGER auditoria_sem_update')
    await cliente.query('DELETE FROM auditoria WHERE clinica_id = $1', [clinicaId])
    await cliente.query('ALTER TABLE auditoria ENABLE TRIGGER auditoria_sem_update')
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}

/**
 * Apaga os MOVIMENTOS DE ESTOQUE de uma clínica de teste.
 *
 * Mesma forma de `apagarTrilhaDeTeste`, e pela mesma razão: a tabela é
 * append-only nas duas camadas (REVOKE para `fir_app`, trigger para o dono), e
 * **precisar desligar a trigger aqui é a prova de que ela funciona**. Só
 * `fir_migrate` consegue, que é exatamente o papel que o REVOKE não alcança.
 *
 * Em PRODUÇÃO nada disto é apagado: desfazer uma baixa é um movimento
 * COMPENSATÓRIO ligado à origem (regra 12). Esta função existe para a fixture
 * e para nada mais.
 *
 * Tudo numa transação — `ALTER TABLE … DISABLE TRIGGER` toma ACCESS EXCLUSIVE
 * e o segura até o COMMIT. Em autocommit, dois arquivos de teste em paralelo
 * interleavam (A desliga, B desliga, A apaga, A religa, B apaga → B estoura em
 * "append-only"), e o sintoma seria vermelho alternado acusando um defeito que
 * não existe.
 */
export async function apagarMovimentosDeEstoqueDeTeste(
  cliente: pg.Client,
  clinicaId: string,
): Promise<void> {
  await cliente.query('BEGIN')
  try {
    await cliente.query('ALTER TABLE movimentos_de_estoque DISABLE TRIGGER movimentos_sem_update')
    await cliente.query('DELETE FROM movimentos_de_estoque WHERE clinica_id = $1', [clinicaId])
    await cliente.query('ALTER TABLE movimentos_de_estoque ENABLE TRIGGER movimentos_sem_update')
    // A diferença reconhecida (0085) é append-only pela mesma razão e aponta
    // para a contagem e o item: sai junto, antes deles.
    await cliente.query(
      'ALTER TABLE diferencas_reconhecidas DISABLE TRIGGER diferencas_reconhecidas_sem_update',
    )
    await cliente.query('DELETE FROM diferencas_reconhecidas WHERE clinica_id = $1', [clinicaId])
    await cliente.query(
      'ALTER TABLE diferencas_reconhecidas ENABLE TRIGGER diferencas_reconhecidas_sem_update',
    )
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}

/**
 * Apaga os ALERTAS DO MEDX (0122) de uma clínica de teste, ou os que um
 * operador de teste viu. Mesma forma das de cima: o alerta só sai pela
 * retenção (90 dias depois de visto, gatilho `alerta_do_medx_so_sai_pela_retencao`),
 * e precisar desligar o gatilho aqui é a prova de que ele funciona.
 */
export async function apagarAlertasDoMedxDeTeste(
  cliente: pg.Client,
  coluna: 'clinica_id' | 'visto_por',
  id: string,
): Promise<void> {
  await cliente.query('BEGIN')
  try {
    await cliente.query('ALTER TABLE alertas_do_medx DISABLE TRIGGER alerta_do_medx_so_sai_pela_retencao')
    await cliente.query(`DELETE FROM alertas_do_medx WHERE ${coluna} = $1`, [id])
    await cliente.query('ALTER TABLE alertas_do_medx ENABLE TRIGGER alerta_do_medx_so_sai_pela_retencao')
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}

/**
 * Apaga os PAGAMENTOS DE CONTA DESFEITOS de uma clínica de teste (0040).
 *
 * Mesma forma de `apagarMovimentosDeEstoqueDeTeste`: append-only nas duas
 * camadas, e precisar desligar a trigger aqui é a prova de que ela funciona.
 * Em PRODUÇÃO nada disto é apagado — desfazer um desfazer é pagar de novo.
 *
 * Tem de rodar ANTES de apagar `contas_a_pagar` e `pessoas`, que a linha
 * referencia.
 */
export async function apagarPagamentosDesfeitosDeTeste(
  cliente: pg.Client,
  clinicaId: string,
): Promise<void> {
  await cliente.query('BEGIN')
  try {
    await cliente.query(
      'ALTER TABLE pagamentos_de_conta_desfeitos DISABLE TRIGGER pagamentos_desfeitos_sem_update',
    )
    await cliente.query('DELETE FROM pagamentos_de_conta_desfeitos WHERE clinica_id = $1', [
      clinicaId,
    ])
    await cliente.query(
      'ALTER TABLE pagamentos_de_conta_desfeitos ENABLE TRIGGER pagamentos_desfeitos_sem_update',
    )
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}

/**
 * Apaga as FOTOGRAFIAS DE KPI de uma clínica de teste (0098). Mesma forma de
 * `apagarPagamentosDesfeitosDeTeste`: append-only nas duas camadas, e
 * precisar desligar a trigger aqui é a prova de que ela funciona.
 */
export async function apagarFotografiasDeKpiDeTeste(cliente: pg.Client, clinicaId: string): Promise<void> {
  await cliente.query('BEGIN')
  try {
    await cliente.query('ALTER TABLE fotografias_de_kpi DISABLE TRIGGER fotografias_de_kpi_sem_update')
    await cliente.query('DELETE FROM fotografias_de_kpi WHERE clinica_id = $1', [clinicaId])
    await cliente.query('ALTER TABLE fotografias_de_kpi ENABLE TRIGGER fotografias_de_kpi_sem_update')
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}

/**
 * Apaga `pacientes_da_exportacao` de uma clínica de teste (0104). Mesma forma
 * das duas acima: append-only nas duas camadas. Antes de `pacientes` e da
 * trilha, para as quais a linha aponta.
 */
export async function apagarPacientesDaExportacaoDeTeste(cliente: pg.Client, clinicaId: string): Promise<void> {
  await cliente.query('BEGIN')
  try {
    await cliente.query('ALTER TABLE pacientes_da_exportacao DISABLE TRIGGER pacientes_da_exportacao_sem_update')
    await cliente.query('DELETE FROM pacientes_da_exportacao WHERE clinica_id = $1', [clinicaId])
    await cliente.query('ALTER TABLE pacientes_da_exportacao ENABLE TRIGGER pacientes_da_exportacao_sem_update')
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}

/**
 * Desfaz um OPERADOR de teste, trilha do painel inclusive.
 *
 * `auditoria_do_painel` é append-only nas duas camadas, como a `auditoria`, e
 * precisar desligar a trigger aqui é a prova de que ela funciona. Só o DONO
 * da tabela consegue (`fir_migrate`) — que é exatamente o papel que o
 * `REVOKE` não alcança e que a trigger existe para alcançar.
 *
 * Em PRODUÇÃO nada disto é apagado: o operador se desativa (`ativo = false`)
 * e a trilha dele continua sendo a resposta a "quem entrou no painel".
 */
export async function apagarOperadorDeTeste(cliente: pg.Client, operadorId: string): Promise<void> {
  // A conta de gestão do operador (0061, ADR 0024) sai junto: sem isto, cada
  // execução deixaria uma conta geral desativada para trás.
  const conta = (
    await cliente.query<{ id: string }>(
      'SELECT usuario_gestao_id AS id FROM contas_de_gestao_do_operador WHERE operador_id = $1',
      [operadorId],
    )
  ).rows[0]?.id
  await cliente.query('DELETE FROM sessoes_de_operador WHERE operador_id = $1', [operadorId])
  // O alerta do MedX que ele marcou como visto (0122) aponta para ele.
  await apagarAlertasDoMedxDeTeste(cliente, 'visto_por', operadorId)
  await cliente.query('BEGIN')
  try {
    await cliente.query(
      'ALTER TABLE auditoria_do_painel DISABLE TRIGGER auditoria_do_painel_sem_update',
    )
    await cliente.query('DELETE FROM auditoria_do_painel WHERE ator_id = $1', [operadorId])
    if (conta) {
      await cliente.query(
        'DELETE FROM auditoria_do_painel WHERE ator_id = $1 OR entidade_id = $1::text',
        [conta],
      )
    }
    await cliente.query(
      'ALTER TABLE auditoria_do_painel ENABLE TRIGGER auditoria_do_painel_sem_update',
    )
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
  await cliente.query('DELETE FROM operadores WHERE id = $1', [operadorId])
  if (conta) {
    await cliente.query('DELETE FROM sessoes_de_carteira WHERE usuario_gestao_id = $1', [conta])
    // Se o teste escreveu algo COMO a conta (ela é referência de outras
    // tabelas), ela fica — desativada pelo gatilho da 0061, nunca ativa.
    await cliente.query('DELETE FROM usuarios_gestao WHERE id = $1', [conta]).catch(() => undefined)
  }
}

/**
 * Desfaz o HISTÓRICO DE GRUPO de uma clínica de teste (migration 0025).
 *
 * Mesma forma de `apagarTrilhaDeTeste`: append-only nas duas camadas, e
 * precisar desligar a trigger aqui é a prova de que ela funciona. Só
 * `fir_migrate` consegue — o papel que o REVOKE (para `fir_app` e para
 * `fir_carteira`) não alcança.
 *
 * Em PRODUÇÃO nada disto é apagado: mudar de grupo de novo é uma linha nova,
 * nunca `DELETE` na antiga (ADR 0011/0012).
 */
export async function apagarHistoricoGrupoDeTeste(cliente: pg.Client, clinicaId: string): Promise<void> {
  // O `DISABLE TRIGGER` trava as duas tabelas inteiras, e a produção as escreve
  // nas DUAS ordens (criar clínica: histórico → participação; encerrar
  // participação: participação → histórico). Nenhuma ordem de trava daqui evita
  // o deadlock com outro arquivo de teste rodando em paralelo
  // (`trocar-pagador`, 2026-11-17): o Postgres desfaz um dos dois, e a limpeza,
  // que é idempotente, tenta de novo.
  for (let tentativa = 1; ; tentativa++) {
    try {
      await apagarHistoricoGrupoUmaVez(cliente, clinicaId)
      return
    } catch (e) {
      const deadlock = typeof e === 'object' && e !== null && 'code' in e && e.code === '40P01'
      if (!deadlock || tentativa >= 5) throw e
      await new Promise((r) => setTimeout(r, 50 * tentativa))
    }
  }
}

async function apagarHistoricoGrupoUmaVez(cliente: pg.Client, clinicaId: string): Promise<void> {
  await cliente.query('BEGIN')
  try {
    await cliente.query(
      'ALTER TABLE historico_grupo_da_clinica DISABLE TRIGGER historico_grupo_da_clinica_sem_update',
    )
    await cliente.query('DELETE FROM historico_grupo_da_clinica WHERE clinica_id = $1', [clinicaId])
    // A participação também é append-only (0068): só o teste a apaga.
    await cliente.query('ALTER TABLE participacao_clinica_grupo DISABLE TRIGGER participacao_regras')
    await cliente.query('DELETE FROM participacao_clinica_grupo WHERE clinica_id = $1', [clinicaId])
    await cliente.query('ALTER TABLE participacao_clinica_grupo ENABLE TRIGGER participacao_regras')
    await cliente.query(
      'ALTER TABLE historico_grupo_da_clinica ENABLE TRIGGER historico_grupo_da_clinica_sem_update',
    )
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}

/**
 * As tabelas de negócio que uma clínica de teste deixa para trás, na ordem em
 * que as chaves estrangeiras permitem apagar.
 */
const EM_ORDEM_DE_APAGAR = [
  // A PRIMEIRA, e por um motivo: `origens_da_v20` (0021) referencia só
  // `clinicas`, mas o `id_interno` dela aponta por CONVENÇÃO para linhas de
  // tudo o que vem abaixo — sem FK, de propósito, porque o destino é uma
  // tabela diferente por entidade. Apagá-la antes mantém o laço legível: a
  // ordem aqui é a das chaves estrangeiras, e esta linha não tem nenhuma para
  // obedecer.
  'origens_da_v20',
  // Filho antes de pai: `recebimentos` aponta para `tarefas`, `pacientes` e
  // (desde a 0010) `programas`.
  'recebimentos',
  // Os programas (0010). `itens_do_programa` aponta para `programas` e
  // `procedimentos`; `tarefas` aponta para `programas` e `procedimentos`; e
  // `programas` aponta de VOLTA para `tarefas` — o ciclo que
  // `soltarCiclosDoPrograma`, abaixo, desfaz antes deste laço começar.
  'itens_do_programa',
  // O financeiro (0009). `caixa_por_forma` aponta para `caixas_do_dia`;
  // `contas_a_pagar`, `caixas_do_dia`, `cobrancas`, `metas_do_mes` e
  // `configuracao_financeira` apontam para `pessoas`, e `cobrancas` também
  // para `pacientes` — todos antes dos três pais lá embaixo.
  // As outras entradas (0087): `outras_entradas` aponta para a categoria e para
  // `pessoas`, então vem antes das duas. (`recebimento_partes` não precisa de linha
  // aqui: sai em CASCATA com `recebimentos`, a primeira da lista.)
  'outras_entradas',
  'categorias_de_entrada',
  'categorias_de_despesa',
  'caixa_por_forma',
  'caixas_do_dia',
  // O histórico dos reabertos (0115) aponta para `pessoas`. O dono apaga
  // (só o UPDATE é recusado pela trigger).
  'caixas_reabertos',
  'cobrancas',
  'configuracao_financeira',
  'contas_a_pagar',
  'metas_do_mes',
  // A contagem (0017). `contagens_de_estoque` aponta para `tarefas` — a tarefa
  // que leva a lista para quem conta —, então as três vêm ANTES dela.
  // `movimentos_de_estoque` já saiu (append-only, fora deste laço), e era ele
  // que apontava para o grupo de contagem.
  'contado_na_contagem',
  'itens_da_contagem',
  'contagens_de_estoque',
  // Os cartões em revisão (0118) apontam para `tarefas`, `pessoas` e para a
  // escolha errada; vêm antes das três.
  'cartoes_em_revisao_do_medx',
  'escolhas_erradas_do_medx',
  // A agenda externa (0037). O vínculo aponta para `tarefas`, então vem antes.
  'compromissos_externos',
  'tarefas',
  // Os grupos de colaboradores (0083/0084): `tarefas.grupo_id` aponta para o
  // grupo (por isso depois de `tarefas`), os membros apontam para grupo e
  // pessoa, e o grupo aponta para `pessoas` (`criado_por`).
  'membros_de_grupo',
  'grupos_da_equipe',
  // Indicadores (0098): `tarefas.kpi_id` aponta para `kpis` (por isso depois de
  // `tarefas`); a meta aponta para série, KR e KPI; a série para KR e KPI; o KR
  // para OKR e KPI. Todos apontam para `pessoas`. `fotografias_de_kpi` é
  // append-only e sai antes do laço, em `apagarFotografiasDeKpiDeTeste`.
  // `metas_de_pessoa` vem ANTES de `kpis` desde a 0127 (a ação da equipe
  // aponta para o KPI) — e continua antes de `fichas_de_pessoa`, lá embaixo.
  'metas_de_pessoa',
  'metas_de_kpi',
  'series_de_meta',
  'resultados_chave',
  'okrs',
  'lancamentos_de_kpi',
  'kpis',
  // Depois de `tarefas`, que aponta para as três pela chave estrangeira
  // COMPOSTA `(coluna, clinica_id)`: o filho vai antes do pai.
  // `campanhas` entra aqui pela 0020: `tarefas.campanha_id` e
  // `pacientes.campanha_id` a referenciam, e `pacientes` vem bem mais abaixo —
  // por isso o `UPDATE` que solta o vínculo do paciente roda antes do laço,
  // em `soltarCiclosDoPrograma`.
  'campanhas',
  'motivos_de_perda',
  'programas',
  // O estoque (0015 e 0016). `insumos_do_procedimento` e `procedimentos`
  // apontam para `itens_de_estoque` desde a 0016, então vêm ANTES dele;
  // `itens_de_estoque` aponta para `locais_de_estoque`, `unidades` e
  // `pessoas`. `movimentos_de_estoque` NÃO entra neste laço: ele é
  // append-only, e sai por `apagarMovimentosDeEstoqueDeTeste`.
  'insumos_do_procedimento',
  'procedimentos',
  // A nota de entrada (0017). `vinculos_de_nota` aponta para
  // `itens_de_estoque`; `notas_de_entrada` não aponta para nada do estoque, e
  // quem apontava para ela era o movimento, já apagado acima.
  'vinculos_de_nota',
  'notas_de_entrada',
  'itens_de_estoque',
  'locais_de_estoque',
  // O pessoal (0018). Os três filhos apontam para `fichas_de_pessoa` pela
  // chave COMPOSTA `(clinica_id, ficha_id)`, e a ficha aponta para `pessoas`
  // (o usuário ligado, o gestor e quem a criou) — então os quatro vêm ANTES
  // de `pessoas`, lá embaixo. `configuracao_de_pessoal` também aponta para
  // `pessoas`, por `atualizada_por`.
  'banco_de_horas',
  'documentos_da_pessoa',
  'ferias_da_pessoa',
  // A segunda fatia do pessoal (0019). As duas apontam para
  // `fichas_de_pessoa` pela MESMA chave composta `(clinica_id, ficha_id)`, e
  // `conversas_1a1.por_id` aponta para `pessoas` — então as duas vêm antes da
  // ficha e muito antes de `pessoas` (`metas_de_pessoa` subiu para antes de
  // `kpis`, pela 0127).
  'conversas_1a1',
  'fichas_de_pessoa',
  'configuracao_de_pessoal',
  // A agenda externa (0037) aponta para `pessoas` pelo responsável. O vínculo
  // do paciente do MedX (0093) aponta para `pacientes`; o registro de ciclo e
  // a integração (0092) não apontam para nada além da clínica.
  'agendas_externas',
  'ciclos_da_agenda_externa',
  'leituras_de_faturamento_externo',
  'historico_de_faturamento_externo',
  // O MedX por grupo (0116): a supressão aponta para `pacientes`; as outras,
  // só para a clínica.
  'catalogo_do_teste',
  'posse_de_agendamento_externo',
  'escolhas_inativas_do_medx',
  'supressoes_de_agenda_externa',
  'integracoes_da_clinica',
  'pacientes_externos',
  'pacientes',
  'unidades',
  'sessoes',
  'tentativas_login',
  // O acesso por e-mail (0097): os dois apontam para `pessoas`. O link tem
  // trilha pelo trigger; o evento não tem (LGPD L6).
  'links_de_acesso',
  'eventos_de_acesso',
  // Os favoritos de relatório (0104) apontam para `pessoas` (`criado_por`).
  'relatorios_favoritos',
  // O contador do limite dos relatórios (0108).
  'tentativas_de_relatorio',
  'pessoas',
  'perfis',
] as const

/**
 * Desfaz uma clínica de teste por inteiro.
 *
 * A ordem importa duas vezes. As chaves estrangeiras mandam apagar filho
 * antes de pai; e cada `DELETE` acima ACRESCENTA linha na trilha — a trigger
 * não distingue teste de produção. Por isso a trilha vai por último, quando
 * ninguém mais está gerando linha nela, e `clinicas` depois dela, porque
 * `auditoria.clinica_id` referencia `clinicas(id)`.
 */
export async function apagarClinicaDeTeste(cliente: pg.Client, clinicaId: string): Promise<void> {
  await declararAtorSistema(cliente)
  await soltarCiclosDoPrograma(cliente, clinicaId)
  // ANTES do laço: o movimento aponta para `tarefas`, `pacientes`,
  // `procedimentos`, `programas` e `itens_de_estoque` — todos apagados abaixo.
  await apagarMovimentosDeEstoqueDeTeste(cliente, clinicaId)
  // ANTES do laço também: aponta para `contas_a_pagar` e `pessoas`.
  await apagarPagamentosDesfeitosDeTeste(cliente, clinicaId)
  await apagarAlertasDoMedxDeTeste(cliente, 'clinica_id', clinicaId)
  // ANTES do laço: aponta para `kpis`.
  await apagarFotografiasDeKpiDeTeste(cliente, clinicaId)
  // ANTES do laço: aponta para `pacientes` e para a linha da trilha.
  await apagarPacientesDaExportacaoDeTeste(cliente, clinicaId)
  for (const tabela of EM_ORDEM_DE_APAGAR) {
    await cliente.query(`DELETE FROM ${tabela} WHERE clinica_id = $1`, [clinicaId])
  }
  // Desde a 0067 toda clínica criada por um operador nasce com Cliente Firmare
  // e linha de histórico de grupo: sem apagá-los, `clinicas` não sai.
  //
  // Numa transação, com o cliente travado ANTES: o job de uso diário de outro
  // arquivo de teste, rodando em paralelo, inseria uma linha nova entre os dois
  // DELETEs e o segundo quebrava na FK. O INSERT dele precisa de FOR KEY SHARE
  // na linha do cliente, que o FOR UPDATE daqui segura até o COMMIT.
  await cliente.query('BEGIN')
  try {
    await cliente.query('SELECT id FROM clientes_carteira WHERE clinica_id = $1 FOR UPDATE', [clinicaId])
    await cliente.query('DELETE FROM uso_diario_cliente WHERE cliente_carteira_id IN (SELECT id FROM clientes_carteira WHERE clinica_id = $1)', [clinicaId])
    await cliente.query('DELETE FROM kpis_na_carteira WHERE cliente_carteira_id IN (SELECT id FROM clientes_carteira WHERE clinica_id = $1)', [clinicaId])
    await cliente.query('DELETE FROM clientes_carteira WHERE clinica_id = $1', [clinicaId])
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
  await apagarHistoricoGrupoDeTeste(cliente, clinicaId)
  await apagarTrilhaDeTeste(cliente, clinicaId)
  await cliente.query('DELETE FROM clinicas WHERE id = $1', [clinicaId])
}

/**
 * Desfaz o CICLO de chaves estrangeiras que a 0010 introduziu.
 *
 * `tarefas.programa_id` aponta para `programas`, e
 * `programas.tarefa_de_origem_id` aponta de volta para `tarefas`. Nenhuma das
 * duas pode ser apagada primeiro, e nenhuma ordem de `DELETE` resolve isso.
 *
 * O ciclo é deliberado e nenhuma das duas pontas é dispensável: a sessão
 * precisa saber de que programa é, e o programa precisa saber qual orçamento
 * o montou (é o índice `programa_por_origem` que impede o mesmo cartão de
 * montar dois programas). Em PRODUÇÃO nada disto é apagado — a clínica se
 * desativa, a pessoa se desativa, a tarefa recebe `excluida_em`. Só a fixture
 * precisa desmontar, e por isso a solução mora aqui e não num
 * `ON DELETE SET NULL` que mudaria o comportamento de produção.
 */
async function soltarCiclosDoPrograma(cliente: pg.Client, clinicaId: string): Promise<void> {
  await cliente.query('UPDATE programas SET tarefa_de_origem_id = NULL WHERE clinica_id = $1', [
    clinicaId,
  ])
  /**
   * E o vínculo de CAMPANHA do paciente (0020).
   *
   * Não é ciclo: é ORDEM impossível. `pacientes.campanha_id` referencia
   * `campanhas`, e `campanhas` precisa ser apagada antes de `pessoas`
   * (`criada_por`) — mas `pacientes` vem DEPOIS de `campanhas` no laço,
   * porque `tarefas` aponta para os dois. Soltar o vínculo aqui é a mesma
   * solução pela mesma razão: só a fixture desmonta, e um
   * `ON DELETE SET NULL` mudaria o comportamento de produção.
   */
  await cliente.query('UPDATE pacientes SET campanha_id = NULL WHERE clinica_id = $1', [clinicaId])
}

/**
 * Desde a 0068 um Cliente Firmare com clínica exige a clínica PARTICIPANDO do
 * grupo. Fixture de teste que insere `clientes_carteira (grupo_id, clinica_id)`
 * na mão chama isto ANTES, com o `migrate` (dono do banco). Idempotente.
 * Usa um operador de teste fixo; o gatilho exige operador como autor.
 */
export async function participarDoGrupoDeTeste(
  cliente: pg.Client,
  clinicaId: string,
  grupoId: string,
): Promise<void> {
  let op = (await cliente.query<{ id: string }>(`SELECT id FROM operadores WHERE usuario = 'participacao-de-teste'`)).rows[0]?.id
  if (!op) {
    op = (
      await cliente.query<{ id: string }>(
        `INSERT INTO operadores (usuario, nome, senha_hash) VALUES ('participacao-de-teste', 'Participação de teste', 'x') RETURNING id`,
      )
    ).rows[0]!.id
  }
  await cliente.query('BEGIN')
  try {
    await cliente.query(`SELECT set_config('app.pessoa_id', $1, true)`, [`operador:${op}`])
    await cliente.query(
      `INSERT INTO participacao_clinica_grupo (clinica_id, grupo_id, adicionado_por, motivo)
       SELECT $1, $2, $3, 'fixture de teste'
        WHERE NOT EXISTS (SELECT 1 FROM participacao_clinica_grupo
                           WHERE clinica_id = $1 AND grupo_id = $2 AND ate IS NULL)`,
      [clinicaId, grupoId, op],
    )
    await cliente.query('COMMIT')
  } catch (e) {
    await cliente.query('ROLLBACK')
    throw e
  }
}
