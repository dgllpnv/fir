import { randomUUID } from 'node:crypto'
import {
  daUnidade,
  diaCivil,
  diasEntre,
  Dinheiro,
  ehErro,
  horaCivil,
  inicioDoDia,
  type PagamentoExterno,
  type Relogio,
  somarDias,
  somarMeses,
  type TotalDoDia,
  totaisPorDia,
} from '@fir/domain'
import { z } from 'zod'
import type { BancoService } from '../../banco/banco.service'
import type { ClinicaId } from '../../banco/clinica-id'
import type { AberturaDeIntegracoes, ImpressoesDeIntegracoes } from '../cofre-de-integracoes'
import { alertarOperador } from './alertas-do-medx'
import { diaDoPagamento, idDoMedx, relogioDoMedx } from './borda-do-medx'
import { ErroDoMedx, MENSAGENS_DO_MEDX } from './erros'
import { type LeitorDoMedx, Pagina, type Sessao } from './leitor-do-medx'
import { MENSAGENS_DA_CONTA_DO_MEDX } from './mensagens-da-conta'
import type { RitmoDaContaDoMedx } from './ritmo-da-conta'

/**
 * A LEITURA DO FATURAMENTO DO MEDX (spec `integracao-medx.md` C.1–C.7; ticket T5;
 * parecer de números; ADR `2026-11-16-faturamento-do-medx`).
 *
 * **Fonte (G2): `GET /financas/lancamentos?tipo=receber&status=pago`, pela data
 * do pagamento.** O valor é `valorOriginal`: a documentação do MedX diz que,
 * no lançamento, "`valorOriginal` é o crédito e `valorPago` é o débito ou a
 * taxa, não o valor liquidado". Somar `valorPago`, como a spec escreveu antes
 * de ler essa linha, somaria as taxas do cartão. A calibração C.0 confirma com
 * dado real antes de ligar em qualquer clínica (ADR).
 *
 * Só conta lançamento **de fatura** (`faturaId` presente): lançamento manual e
 * sinal de orçamento ficam fora (orçamento nunca é receita, regra 4; A3). A
 * quantidade dos que ficaram fora vai para o log, sem valor.
 *
 * **Só a unidade escolhida** (spec `medx-o-que-e-desta-clinica` R4, R6,
 * NG-2, NG-8, SG-7): a clínica do FIR é UMA unidade do MedX, e as linhas do
 * dia são da ESCOLHA (`escolha_id`), nunca do id da unidade, que se repete
 * entre contas.
 *
 * O ciclo, numa clínica:
 *  0. Falha fechada (R3): a conta tem de ser admissível nesta clínica antes
 *     de a chave abrir, e a rodada espera a vez da conta (`RitmoDaContaDoMedx`,
 *     o MESMO da agenda). Depois, o catálogo de unidades: se a impressão da
 *     unidade escolhida mudou no MedX, junta a nova à conta e PAUSA (R4).
 *  1. Toda hora lê do dia 1º do mês anterior até hoje; uma vez por dia (e
 *     quando o fuso ou a ESCOLHA muda), os últimos 13 meses (A1, N2) — depois
 *     de uma troca, desde o dia mais antigo gravado, se for antes (NG-3.5). Em
 *     janelas de até 85 dias, cada uma alargada 1 dia de cada lado (N-B3), e
 *     sempre com `UnidadeId`.
 *  2. Lê TUDO antes de gravar qualquer coisa. Uma página ruim aborta o ciclo,
 *     e um lançamento sem unidade, ou de outra, também (NG-2).
 *  3. Grava uma linha por dia, inclusive zero, numa transação; o dia que não
 *     mudou não é regravado. Uma leitura que começou antes da última gravada,
 *     ou com outra escolha, não grava nada (A5, NG-3.4). Histórico só quando
 *     muda (A6).
 *  4. Trava de leitura vazia: sem nenhum pagamento onde antes havia, NA MESMA
 *     ESCOLHA, aborta e não zera nada.
 */
const PROVEDOR = 'medx'
/** 85 dias + 1 de cada lado + o dia inteiro do fim: dentro dos 90 da API. */
const DIAS_POR_JANELA = 85
const MESES_DA_RELEITURA = 12
/** A releitura completa roda na primeira hora cheia depois das 02:00 da clínica. */
const HORA_DA_RELEITURA = '02:00'

/** Mensagens do catálogo (S-8): o texto do MedX nunca vira `ultimo_erro`. */
export const MENSAGENS_DO_FATURAMENTO = {
  vazia: 'O MedX respondeu sem nenhum pagamento num período em que antes havia. Nada foi alterado.',
  sem_escopo: 'O usuário do MedX não tem a permissão de lançamentos. O faturamento não foi lido.',
} as const

// Lista branca (B.0): do lançamento, só id, data do pagamento, valor, se é de
// fatura e o id da UNIDADE (R6) — este só para conferir o filtro, em memória;
// o nome da unidade é descartado pelo `strip` do Zod.
const Lancamento = z.object({
  id: z.number().int(),
  pagamento: z.string().max(40).nullable().optional(),
  valorOriginal: z.string().max(40),
  faturaId: z.number().int().nullable().optional(),
  unidade: z.object({ id: z.number().int() }).nullable().optional(),
})
const PaginaDeLancamentos = z.object({ items: z.array(Lancamento), page: Pagina })

export type ResultadoDoFaturamento =
  | { tipo: 'desligado' }
  | { tipo: 'ok'; dias: number; pagamentos: number; completa: boolean }
  /** Uma leitura que começou depois desta já tinha gravado (A5): nada foi escrito. */
  | { tipo: 'superada' }
  | { tipo: 'falhou'; erro: string }

type Guardado = {
  segredo_cifrado: Buffer | null
  segredo_versao: number | null
  impressao_da_chave: string | null
  faturamento_releitura_em: Date | null
  faturamento_fuso_lido: string | null
  conta_do_medx_id: string | null
  escolha_id: string | null
  unidade_externa_id: string | null
  impressao_da_unidade: string | null
  faturamento_escolha_lida: string | null
  /** O usuário do MedX dono da chave, gravado pelo teste verde. */
  usuario_externo_id: string | null
  /** O dia mais antigo que a clínica tem gravado, de QUALQUER escolha (NG-3.5). */
  mais_antigo: string | null
  admissivel: boolean | null
  motivo: string | null
}

/**
 * A escolha ativa (spec `medx-o-que-e-desta-clinica` R4, R6, NG-8), em
 * memória: as linhas do dia são DELA (`id`); a leitura pede e confere a
 * `unidade`; a `impressao` é conferida contra o catálogo antes de ler.
 */
type Escolha = { id: string; unidade: string; impressao: string; usuario: string | null }

class FalhaDoFaturamento extends Error {}

export class FaturamentoDoMedx {
  constructor(
    private readonly banco: BancoService,
    private readonly abertura: AberturaDeIntegracoes,
    private readonly leitor: LeitorDoMedx,
    private readonly relogio: Relogio,
    private readonly impressoes: ImpressoesDeIntegracoes,
    // Sem padrão: o worker passa a MESMA instância da agenda, para escalonar
    // as rodadas de agenda e de faturamento da mesma conta entre si (SG R-1).
    private readonly ritmo: RitmoDaContaDoMedx,
  ) {}

  async lerClinica(clinicaId: ClinicaId, fuso: string): Promise<ResultadoDoFaturamento> {
    const guardado = await this.banco.comoIntegracoes(clinicaId, async (c) => {
      // LG-4: o instantâneo de mais de 24 h sai no início de toda rodada.
      await c.query(`DELETE FROM catalogo_do_teste WHERE testado_em < now() - interval '24 hours'`)
      // R3, "Leitura falha fechada": a admissibilidade vem do BANCO, na mesma
      // leitura, antes de qualquer coisa abrir a chave.
      const r = await c.query<Guardado>(
        `SELECT i.segredo_cifrado, i.segredo_versao, i.impressao_da_chave, i.faturamento_releitura_em,
                i.faturamento_fuso_lido, i.conta_do_medx_id, i.escolha_id, i.unidade_externa_id::text AS unidade_externa_id,
                i.impressao_da_unidade, i.faturamento_escolha_lida, i.usuario_externo_id,
                (SELECT min(l.dia)::text FROM leituras_de_faturamento_externo l
                  WHERE l.clinica_id = i.clinica_id AND l.provedor = i.provedor) AS mais_antigo,
                a.admissivel, a.motivo
           FROM integracoes_da_clinica i
           LEFT JOIN LATERAL conta_do_medx_admissivel() a ON true
          WHERE i.clinica_id = $1 AND i.provedor = $2 AND i.faturamento_ligado AND i.verificacao = 'ok'`,
        [clinicaId, PROVEDOR],
      )
      return r.rows[0]
    })
    // A CHECK do banco exige a unidade escolhida (e com ela o `escolha_id` e a
    // conta) para `faturamento_ligado`; sem ela, aqui, não está ligado — e o
    // leitor não lê sem filtro (SG-7.3, defesa em profundidade).
    if (
      !guardado?.segredo_cifrado ||
      guardado.segredo_versao === null ||
      guardado.impressao_da_chave === null ||
      guardado.conta_do_medx_id === null ||
      guardado.escolha_id === null ||
      guardado.unidade_externa_id === null ||
      guardado.impressao_da_unidade === null
    ) {
      return { tipo: 'desligado' }
    }
    const conta = guardado.conta_do_medx_id
    const escolha: Escolha = {
      id: guardado.escolha_id,
      unidade: guardado.unidade_externa_id,
      impressao: guardado.impressao_da_unidade,
      usuario: guardado.usuario_externo_id,
    }

    // `lido_em` é o INÍCIO da leitura (A5): quem começou antes não grava por cima.
    const lidoEm = this.relogio.agora()
    const hoje = diaCivil(lidoEm, fuso)
    // Outra escolha (conta ou unidade) desde a última leitura completa (NG-3.3, NG-8).
    const outraEscolha = guardado.faturamento_escolha_lida !== escolha.id
    const completa =
      guardado.faturamento_releitura_em === null ||
      guardado.faturamento_fuso_lido !== fuso ||
      outraEscolha ||
      (diaCivil(guardado.faturamento_releitura_em, fuso) < hoje && horaCivil(lidoEm, fuso) >= HORA_DA_RELEITURA)
    const inicioDoMes = `${hoje.slice(0, 7)}-01`
    const de13Meses = somarMeses(inicioDoMes, completa ? -MESES_DA_RELEITURA : -1)
    // A primeira leitura depois da troca cobre desde o dia mais antigo gravado,
    // de qualquer escolha, ou 13 meses, o que for mais antigo (NG-3.5): dia
    // gravado pela unidade velha nunca fica sem a leitura da nova.
    const de = outraEscolha && guardado.mais_antigo !== null && guardado.mais_antigo < de13Meses ? guardado.mais_antigo : de13Meses

    try {
      if (guardado.admissivel !== true) {
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: rodada do faturamento abortada; a conta do MedX não é admissível`)
        throw new FalhaDoFaturamento(
          guardado.motivo === 'outra_chave'
            ? MENSAGENS_DA_CONTA_DO_MEDX.pausada_pela_troca
            : MENSAGENS_DA_CONTA_DO_MEDX.nao_pode_usar,
        )
      }
      // SG R-1: escalonada com as outras rodadas (agenda e faturamento) da mesma conta, e limitada por ela.
      if (!(await this.ritmo.vez(conta))) {
        console.warn(`[integracoes] clínica ${clinicaId}: rodada do faturamento recusada pelo limite da conta do MedX`)
        throw new FalhaDoFaturamento(MENSAGENS_DA_CONTA_DO_MEDX.limite_da_rodada)
      }
      // O AAD leva a clínica do CONTEXTO, nunca a da linha (S-3).
      const chave = this.abertura.abrir(clinicaId, PROVEDOR, guardado.segredo_cifrado, guardado.segredo_versao)
      if (chave === null) {
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a chave guardada não abriu`)
        throw new FalhaDoFaturamento(MENSAGENS_DO_MEDX.chave_invalida)
      }
      const s = await this.leitor.sessao(clinicaId, guardado.impressao_da_chave, chave)
      if (!s.escopos.includes('lancamentos:read')) throw new FalhaDoFaturamento(MENSAGENS_DO_FATURAMENTO.sem_escopo)

      // R4 "A rodada de faturamento confere a unidade antes de ler" (NG-1-v2.4).
      const unidade = await this.unidadeConfere(clinicaId, conta, guardado.impressao_da_chave, escolha, s, lidoEm)
      if (unidade === 'pausou') return { tipo: 'falhou', erro: MENSAGENS_DA_CONTA_DO_MEDX.confira_a_escolha }
      if (unidade === 'superada') return { tipo: 'superada' }

      const { pagamentos, foraDeFatura } = await this.lerPagamentos(clinicaId, s, escolha.unidade, de, hoje, fuso)
      const totais = totaisPorDia(pagamentos, diasDe(de, hoje))
      if ((await this.gravar(clinicaId, escolha, totais, pagamentos.length, lidoEm, hoje, completa, fuso)) === 'superada') {
        console.log(`[faturamento] clínica ${clinicaId}: uma leitura mais nova já gravou; esta foi descartada`)
        return { tipo: 'superada' }
      }
      console.log(
        `[faturamento] clínica ${clinicaId}: ${totais.length} dia(s), ${pagamentos.length} pagamento(s)` +
          `, ${foraDeFatura} fora de fatura${completa ? ', releitura completa' : ''}`,
      )
      return { tipo: 'ok', dias: totais.length, pagamentos: pagamentos.length, completa }
    } catch (e) {
      const erro =
        e instanceof FalhaDoFaturamento
          ? e.message
          : MENSAGENS_DO_MEDX[e instanceof ErroDoMedx ? e.codigo : 'contrato']
      if (e instanceof ErroDoMedx && e.codigo === 'recusada') {
        this.leitor.esquecer(clinicaId)
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: o MedX recusou a chave na leitura do faturamento`)
      }
      if (!(e instanceof ErroDoMedx) && !(e instanceof FalhaDoFaturamento)) {
        console.error('[faturamento] leitura:', e instanceof Error ? e.name : 'erro')
      }
      await this.banco.comoIntegracoes(clinicaId, async (c) => {
        await c.query(
          `UPDATE integracoes_da_clinica
              SET faturamento_ultima_leitura_em = $1, faturamento_ultimo_erro = $2, atualizada_em = now()`,
          [lidoEm, erro.slice(0, 300)],
        )
        // R10.1: o Operador vê a rodada abortada no painel (só o tipo).
        if (e instanceof ErroDoMedx && e.codigo === 'fora_da_unidade') {
          await alertarOperador(c, clinicaId, 'rodada_fora_do_filtro')
        }
      })
      return { tipo: 'falhou', erro }
    }
  }

  /**
   * A impressão da unidade escolhida ainda é a mesma no MedX? Lê o catálogo
   * de `/financas/unidades` (só catálogo, sem paciente) e compara com a
   * gravada na escolha. Se mudou (o documento foi corrigido no MedX) ou a
   * unidade não está mais lá: junta as impressões vistas à conta (R1) e
   * PAUSA — a escolha sai, como no teste de conexão ("a escolha sobrevive só
   * se a impressão escolhida estiver entre as vistas"), com "Confira qual
   * clínica do MedX é esta". Nada é lido. `superada`: a escolha mudou
   * enquanto esta rodada lia o catálogo, e a troca vale.
   */
  private async unidadeConfere(
    clinicaId: ClinicaId,
    conta: string,
    impressaoDaChave: string,
    escolha: Escolha,
    s: Sessao,
    lidoEm: Date,
  ): Promise<'confere' | 'pausou' | 'superada'> {
    // A unidade sem documento leva o usuário do MedX na impressão (ADR
    // `2026-12-03-unidade-sem-documento-do-medx`); a escolha gravada antes
    // dela, com a impressão antiga, continua conferindo.
    const usuario = escolha.usuario ?? (await this.leitor.usuarioAtual(s)).id
    const antigas = new Set<string>()
    const { unidades } = await this.leitor.catalogoDeUnidades(s, (id, documento) => {
      if ((documento ?? '').replace(/\D/g, '') === '') antigas.add(`${id}|${this.impressoes.daUnidadeSemDocumentoAntiga(PROVEDOR, id)}`)
      return this.impressoes.daUnidade(PROVEDOR, id, documento, usuario)
    })
    if (unidades.some((u) => u.id === escolha.unidade && u.impressao === escolha.impressao)) return 'confere'
    if (antigas.has(`${escolha.unidade}|${escolha.impressao}`)) return 'confere'

    const pausou = await this.banco.comoIntegracoes(clinicaId, async (c) => {
      if (unidades.length > 0) {
        // A chave é a vigente da conta (a conta é admissível): serve de prova
        // da conta, e é ela que segura a unidade cujo documento mudou (NG-1-v2).
        await c.query('SAVEPOINT juntar_impressoes')
        const r = await c.query<{ id: string | null }>('SELECT resolver_conta_do_medx($1::text[], $2) AS id', [
          unidades.map((u) => u.impressao),
          impressaoDaChave,
        ])
        if (r.rows[0]?.id !== conta) {
          // Ambígua ou outra conta: nada se junta; o teste de conexão decide.
          await c.query('ROLLBACK TO SAVEPOINT juntar_impressoes')
          console.warn(`[integracoes] ALERTA clínica ${clinicaId}: as unidades vistas na rodada do faturamento não caem na conta da clínica`)
        }
      }
      await c.query(`SELECT set_config('app.motivo', $1, true)`, [
        'A impressão da unidade escolhida mudou no MedX: confira qual clínica do MedX é esta (R4)',
      ])
      // Só se a escolha ainda é a desta rodada: uma troca no meio não é desfeita.
      const u = await c.query(
        `UPDATE integracoes_da_clinica SET
           unidade_externa_id = NULL, unidade_nome = NULL, unidade_cidade = NULL, impressao_da_unidade = NULL,
           setor_id = NULL, setor_nome = NULL, agenda_ligada = false, faturamento_ligado = false,
           ultimo_erro = $2, faturamento_ultimo_erro = $2, faturamento_ultima_leitura_em = $3, atualizada_em = now()
         WHERE clinica_id = $1 AND provedor = 'medx' AND escolha_id = $4`,
        [clinicaId, MENSAGENS_DA_CONTA_DO_MEDX.confira_a_escolha, lidoEm, escolha.id],
      )
      await c.query(`SELECT set_config('app.motivo', '', true)`)
      return u.rowCount === 1
    })
    if (!pausou) return 'superada'
    console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a unidade escolhida mudou no MedX; a escolha saiu e o faturamento pausou`)
    return 'pausou'
  }

  /**
   * Todas as janelas, todas as páginas, só da unidade escolhida (R6). Qualquer
   * coisa fora do contrato lança, e nada é gravado.
   */
  private async lerPagamentos(
    clinicaId: ClinicaId,
    s: Sessao,
    unidade: string,
    de: string,
    ate: string,
    fuso: string,
  ): Promise<{ pagamentos: PagamentoExterno[]; foraDeFatura: number }> {
    const porId = new Map<number, PagamentoExterno>()
    let foraDeFatura = 0
    for (const j of janelas(de, ate)) {
      const query = {
        Tipo: 'receber',
        Status: 'pago',
        // Alargada 1 dia de cada lado: só se gravam dias inteiros (N-B3). O
        // fim é inclusivo na API; o último instante do dia seguinte ao fim.
        PagamentoInicio: relogioDoMedx(inicioDoDia(somarDias(j.de, -1), fuso)),
        PagamentoFim: relogioDoMedx(new Date(inicioDoDia(somarDias(j.ate, 2), fuso).getTime() - 1000)),
        // Só a unidade escolhida (R6): o id com sinal, como o banco o guarda.
        UnidadeId: unidade,
        Limit: '100',
      }
      await this.leitor.paginar(
        s,
        '/financas/lancamentos',
        query,
        PaginaDeLancamentos,
        (p) => {
          // A conferência (SG-7, NG-2): TODO lançamento — de fatura ou não,
          // pago ou não — é da unidade pedida. Um só sem unidade, ou de outra,
          // prova que o filtro não foi aplicado: o ciclo inteiro aborta antes
          // de qualquer item ser aceito. A unidade que vale é a DO LANÇAMENTO.
          const conferida = daUnidade(
            p.items.map((l) => ({ unidade: l.unidade === null || l.unidade === undefined ? null : idDoMedx(l.unidade.id) })),
            unidade,
          )
          if (ehErro(conferida)) {
            console.warn(
              `[integracoes] ALERTA clínica ${clinicaId}: ${conferida.erro.fora} lançamento(s) fora da unidade escolhida; ciclo do faturamento abortado`,
            )
            throw new ErroDoMedx('fora_da_unidade')
          }
          for (const l of p.items) {
            if (l.pagamento === null || l.pagamento === undefined) continue
            const valor = Dinheiro.deDecimalExterno(l.valorOriginal)
            if (ehErro(valor)) throw new ErroDoMedx('contrato')
            if (valor.valor.exatoEmDezmilesimos === 0n) continue
            if (l.faturaId === null || l.faturaId === undefined) {
              foraDeFatura++
              continue
            }
            const dia = diaDoPagamento(l.pagamento, fuso)
            if (dia === null) throw new ErroDoMedx('contrato')
            // As janelas se sobrepõem na borda: o mesmo lançamento vem duas vezes.
            porId.set(l.id, { dia, centavos: valor.valor.centavos, exatoEmDezmilesimos: valor.valor.exatoEmDezmilesimos })
          }
        },
        { decimais: ['valorOriginal'] },
      )
    }
    return { pagamentos: [...porId.values()], foraDeFatura }
  }

  private async gravar(
    clinicaId: ClinicaId,
    escolha: Escolha,
    totais: readonly TotalDoDia[],
    pagamentosLidos: number,
    lidoEm: Date,
    hoje: string,
    completa: boolean,
    fuso: string,
  ): Promise<'gravada' | 'superada'> {
    const leituraId = randomUUID()
    const de = totais[0]?.dia
    const ate = totais.at(-1)?.dia
    if (de === undefined || ate === undefined) return 'gravada'
    const desfecho = await this.banco.comoIntegracoes(clinicaId, async (c) => {
      // Um ciclo por clínica de cada vez (A5).
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('faturamento-externo'), hashtext($1))`, [clinicaId])

      // Uma leitura que começou DEPOIS desta já gravou: ela vale, e esta,
      // com o dado mais velho, não grava nada (A5). Por clínica, e não por
      // dia: o dia que não mudou não é regravado, então o `lido_em` da linha
      // não diz quem leu por último.
      const u = await c.query<{ faturamento_ultimo_sucesso_em: Date | null; escolha_id: string | null }>(
        'SELECT faturamento_ultimo_sucesso_em, escolha_id FROM integracoes_da_clinica WHERE clinica_id = $1 AND provedor = $2',
        [clinicaId, PROVEDOR],
      )
      const ultimo = u.rows[0]?.faturamento_ultimo_sucesso_em ?? null
      if (ultimo !== null && ultimo >= lidoEm) return 'superada' as const
      // A escolha com que esta leitura COMEÇOU não é mais a ativa (troca no
      // meio, NG-3.4): o que ela leu é da unidade velha. Nada é gravado — nem
      // `faturamento_releitura_em`, senão a troca perderia a releitura.
      if (u.rows[0]?.escolha_id !== escolha.id) return 'superada' as const

      const r = await c.query<{ dia: string; faturamento_lido: string; faturamento_exato: string; quantidade_de_pagamentos: number }>(
        `SELECT dia::text AS dia, faturamento_lido::text AS faturamento_lido, faturamento_exato::text AS faturamento_exato,
                quantidade_de_pagamentos
           FROM leituras_de_faturamento_externo
          WHERE clinica_id = $5 AND provedor = $1 AND escolha_id = $4 AND dia BETWEEN $2::date AND $3::date
          FOR UPDATE`,
        [PROVEDOR, de, ate, escolha.id, clinicaId],
      )
      const antes = new Map(r.rows.map((l) => [l.dia, l]))

      // Trava de leitura vazia (N-B3.4): nenhum pagamento onde antes havia.
      if (pagamentosLidos === 0 && r.rows.some((l) => l.quantidade_de_pagamentos > 0)) return 'vazia' as const

      const mesCorrente = hoje.slice(0, 7)
      for (const t of totais) {
        const a = antes.get(t.dia)
        if (a === undefined) {
          await c.query(
            `INSERT INTO leituras_de_faturamento_externo
               (clinica_id, provedor, dia, faturamento_lido, faturamento_exato, quantidade_de_pagamentos, lido_em, leitura_id,
                escolha_id, unidade_externa_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              clinicaId,
              PROVEDOR,
              t.dia,
              t.centavos.toString(),
              t.exatoEmDezmilesimos.toString(),
              t.quantidade,
              lidoEm,
              leituraId,
              escolha.id,
              escolha.unidade,
            ],
          )
          continue
        }
        const mudou =
          BigInt(a.faturamento_lido) !== t.centavos ||
          BigInt(a.faturamento_exato) !== t.exatoEmDezmilesimos ||
          a.quantidade_de_pagamentos !== t.quantidade
        // O mesmo total: nada a escrever, nem na trilha (A6).
        if (!mudou) continue
        await c.query(
          `UPDATE leituras_de_faturamento_externo
              SET faturamento_lido = $3, faturamento_exato = $4, quantidade_de_pagamentos = $5, lido_em = $6, leitura_id = $7
            WHERE clinica_id = $9 AND provedor = $1 AND escolha_id = $8 AND dia = $2::date`,
          [PROVEDOR, t.dia, t.centavos.toString(), t.exatoEmDezmilesimos.toString(), t.quantidade, lidoEm, leituraId, escolha.id, clinicaId],
        )
        // O histórico é do número que a gestora vê: centavos e quantidade. Um
        // resíduo de dezmilésimo que muda sem mudar o centavo não é notícia.
        if (BigInt(a.faturamento_lido) !== t.centavos || a.quantidade_de_pagamentos !== t.quantidade) {
          await c.query(
            `INSERT INTO historico_de_faturamento_externo
               (clinica_id, provedor, dia, faturamento_anterior, faturamento_lido, quantidade_de_pagamentos_anterior, quantidade_de_pagamentos,
                lido_em, leitura_id, mes_fechado, escolha_id, unidade_externa_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              clinicaId,
              PROVEDOR,
              t.dia,
              a.faturamento_lido,
              t.centavos.toString(),
              a.quantidade_de_pagamentos,
              t.quantidade,
              lidoEm,
              leituraId,
              t.dia.slice(0, 7) < mesCorrente,
              escolha.id,
              escolha.unidade,
            ],
          )
        }
      }
      await c.query(
        `UPDATE integracoes_da_clinica
            SET faturamento_ultima_leitura_em = $1, faturamento_ultimo_sucesso_em = $1, faturamento_ultimo_erro = '',
                faturamento_releitura_em = CASE WHEN $2 THEN $1 ELSE faturamento_releitura_em END,
                faturamento_fuso_lido = CASE WHEN $2 THEN $3 ELSE faturamento_fuso_lido END,
                faturamento_escolha_lida = CASE WHEN $2 THEN $4::uuid ELSE faturamento_escolha_lida END,
                atualizada_em = now()`,
        [lidoEm, completa, fuso, escolha.id],
      )
      return 'gravada' as const
    })
    if (desfecho === 'vazia') {
      console.warn(`[integracoes] ALERTA clínica ${clinicaId}: leitura de faturamento vazia onde antes havia pagamentos`)
      throw new FalhaDoFaturamento(MENSAGENS_DO_FATURAMENTO.vazia)
    }
    return desfecho
  }
}

/** Os dias `[de, ate]`, inclusive os dois. */
function diasDe(de: string, ate: string): string[] {
  const n = diasEntre(de, ate)
  return Array.from({ length: n + 1 }, (_, i) => somarDias(de, i))
}

/** `[de, ate]` em pedaços de até `DIAS_POR_JANELA` dias, contíguos. */
function janelas(de: string, ate: string): { de: string; ate: string }[] {
  const r: { de: string; ate: string }[] = []
  for (let d = de; d <= ate; d = somarDias(d, DIAS_POR_JANELA)) {
    const fim = somarDias(d, DIAS_POR_JANELA - 1)
    r.push({ de: d, ate: fim < ate ? fim : ate })
  }
  return r
}
