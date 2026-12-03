import type { Painel, PercentualDaMeta } from '@fir/contracts'
import { Dinheiro, exigir, type Relogio } from '@fir/domain'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BancoService } from '../../banco/banco.service'
import type { ClinicaId } from '../../banco/clinica-id'
import {
  apagarClinicaDeTeste,
  apagarOperadorDeTeste,
  declararAtorSistema,
  participarDoGrupoDeTeste,
} from '../../banco/limpeza-de-teste'
import { AGORA, botar, type Cenario, desmontarCenario, FUSO, HOJE, montarCenario, pegar } from '../../tarefas/__tests__/cenario'
import { escolherNoMedxParaTeste } from '../__tests__/escolha-de-teste'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes, SeloDeIntegracoes } from '../cofre-de-integracoes'
import { faturamentoLidoDoMedx } from '../faturamento-lido'
import { MENSAGENS_DO_MEDX } from './erros'
import { FaturamentoDoMedx } from './faturamento-do-medx'
import { LeitorDoMedx } from './leitor-do-medx'
import { MENSAGENS_DA_CONTA_DO_MEDX } from './mensagens-da-conta'
import { RitmoDaContaDoMedx } from './ritmo-da-conta'
import type { Pedido, Transporte } from './transporte'

/**
 * O FATURAMENTO DO MEDX POR UNIDADE (spec `medx-o-que-e-desta-clinica` R3
 * "Leitura falha fechada", R4 "A rodada de faturamento confere a unidade
 * antes de ler", R6; parecer de números NG-2, NG-3, NG-4, NG-6, NG-8; appsec
 * SG-7; ticket T5), contra Postgres REAL e um MedX falso.
 *
 * Seams: "repositórios sobre Postgres real", "`LeitorDoMedx` com o servidor
 * MedX falso" e a HTTP da API (os Indicadores: Painel e meta).
 *
 * Duas clínicas do FIR (`A`, `B`), cada uma de um cenário com a sua equipe, no
 * MESMO grupo e na MESMA conta do MedX (a chave `KX`): A é a unidade 1, B a 2.
 * O MedX falso guarda as unidades e os lançamentos POR CONTA (pela chave), e
 * filtra por `UnidadeId` — a não ser que o teste peça que ele ignore.
 *
 * AGORA = 25/10 02:00Z = 24/10 23:00 na clínica (Bahia). Caixas fechados em
 * 20/10 e 21/10 nas duas clínicas: são os dias que o Painel confere.
 */
type Lanc = {
  pagamento: string
  valor: string
  /** `null`: `"unidade": null`; `'ausente'`: sem o campo; número: o id (com sinal). */
  unidade: number | null | 'ausente'
  faturaId?: number | null
}
type ContaFalsa = { unidades: { id: number; documento: string }[]; lancamentos: Map<number, Lanc> }

const KX = 'medx_chave_conta_x_0123456789abcdefgh'
const KY = 'medx_chave_conta_y_0123456789abcdefgh'
const DOC = { 1: '11.111.111/0001-11', 2: '22.222.222/0001-22', 3: '33.333.333/0001-33', [-7]: '77.777.777/0001-77' } as const
/** A unidade 1 da conta Y: o MESMO id, outra unidade (NG-8). */
const DOC_Y1 = '99.999.999/0001-99'

let cA: Cenario
let cB: Cenario
let A: ClinicaId
let B: ClinicaId
let banco: BancoService
let grupo: string
let operador: string
const contas: string[] = []
const relogio: { instante: Date } & Relogio = {
  instante: AGORA,
  agora() {
    return this.instante
  },
}
/** Minutos depois de AGORA, no mesmo dia da clínica (23:00 + n). A5: cada leitura começa depois da anterior. */
const aos = (minutos: number) => {
  relogio.instante = new Date(AGORA.getTime() + minutos * 60_000)
}

let medx: { contas: Record<string, ContaFalsa>; ignorarUnidade: boolean; aoLerLancamentos?: (() => Promise<void>) | undefined }
const pedidos: Pedido[] = []

const contaDoPedido = (p: Pedido): ContaFalsa => {
  const chave = (p.bearer ?? '').replace(/^jwt:/, '')
  const conta = medx.contas[chave]
  if (conta === undefined) throw new Error('token desconhecido')
  return conta
}

const lancamentosDe = (p: Pedido): string => {
  const de = p.query?.['PagamentoInicio'] ?? ''
  const ate = p.query?.['PagamentoFim'] ?? ''
  const unidade = Number(p.query?.['UnidadeId'])
  const itens = [...contaDoPedido(p).lancamentos.entries()]
    .filter(([, l]) => l.pagamento >= de && l.pagamento <= ate && (medx.ignorarUnidade || l.unidade === unidade))
    .sort(([x], [y]) => x - y)
  // JSON à mão: o valor sai com o TEXTO exato, como o MedX manda.
  const json = itens.map(([id, l]) => {
    const u =
      l.unidade === 'ausente' ? '' : l.unidade === null ? ',"unidade":null' : `,"unidade":{"id":${l.unidade},"nome":"Unidade ${l.unidade}"}`
    const fatura = l.faturaId === undefined ? 900 + id : l.faturaId === null ? 'null' : l.faturaId
    return `{"id":${id},"pagamento":"${l.pagamento}","valorOriginal":${l.valor},"faturaId":${fatura}${u},"paciente":{"id":9,"nome":"Paciente Secreta"}}`
  })
  return `{"items":[${json.join(',')}],"page":{"limit":100,"hasMore":false,"nextCursor":null}}`
}

const transporte: Transporte = async (p) => {
  pedidos.push(p)
  if (p.metodo === 'POST' && p.caminho === '/token') {
    const chave = (p.corpo as { integrationToken: string }).integrationToken
    return JSON.stringify({ accessToken: `jwt:${chave}`, expiresInSeconds: 900, scope: 'agenda:read financas:read lancamentos:read' })
  }
  if (p.caminho === '/financas/unidades') {
    return JSON.stringify({
      // Campos proibidos (R9) vêm junto; o Zod os descarta.
      unidades: contaDoPedido(p).unidades.map((u) => ({
        id: u.id,
        nome: `Unidade ${u.id}`,
        documento: u.documento,
        cnes: '1234567',
        smsTelefone: '71999990000',
      })),
      page: { hasMore: false, nextCursor: null },
    })
  }
  if (p.caminho === '/financas/lancamentos') {
    const gancho = medx.aoLerLancamentos
    medx.aoLerLancamentos = undefined
    if (gancho !== undefined) await gancho()
    return lancamentosDe(p)
  }
  throw new Error(`rota inesperada ${p.caminho}`)
}

const abertura = AberturaDeIntegracoes.doAmbiente()
const impressoes = ImpressoesDeIntegracoes.doAmbiente()
const selo = SeloDeIntegracoes.doAmbiente()
const semRitmo = () => new RitmoDaContaDoMedx({ espacoMs: 0, porMinuto: 1000, porHora: 1000 })
let leitor: LeitorDoMedx
let ritmo: RitmoDaContaDoMedx
const faturamento = () => new FaturamentoDoMedx(banco, abertura, leitor, relogio, impressoes, ritmo)
const ler = (clinica: ClinicaId) => faturamento().lerClinica(clinica, FUSO)

const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await cA.migrate.query<T>(sql, params)).rows
/** R10.1 (T6c): quantas vezes o Operador foi alertado da rodada abortada, no alerta aberto. */
const alertasDeRodadaAbortada = async (clinica: string): Promise<number> =>
  (
    await q<{ ocorrencias: number }>(
      `SELECT ocorrencias FROM alertas_do_medx WHERE clinica_id = $1 AND tipo = 'rodada_fora_do_filtro' AND visto_em IS NULL`,
      [clinica],
    )
  )[0]?.ocorrencias ?? 0
const integracao = async (clinica: string) =>
  (
    await q<{
      escolha_id: string | null
      unidade_externa_id: string | null
      faturamento_ligado: boolean
      ultimo_erro: string
      faturamento_ultimo_erro: string
      faturamento_releitura_em: Date | null
      faturamento_escolha_lida: string | null
      conta_do_medx_id: string | null
    }>(
      `SELECT escolha_id, unidade_externa_id::text AS unidade_externa_id, faturamento_ligado, ultimo_erro,
              faturamento_ultimo_erro, faturamento_releitura_em, faturamento_escolha_lida, conta_do_medx_id
         FROM integracoes_da_clinica WHERE clinica_id = $1`,
      [clinica],
    )
  )[0]!
type Linha = { dia: string; escolha_id: string | null; faturamento_lido: string; quantidade: number }
const linhas = (clinica: string) =>
  q<Linha>(
    `SELECT dia::text AS dia, escolha_id, faturamento_lido::text AS faturamento_lido, quantidade_de_pagamentos AS quantidade
       FROM leituras_de_faturamento_externo WHERE clinica_id = $1 ORDER BY dia, escolha_id`,
    [clinica],
  )
const historicos = async (clinica: string) =>
  Number((await q<{ n: string }>('SELECT count(*)::text AS n FROM historico_de_faturamento_externo WHERE clinica_id = $1', [clinica]))[0]!.n)
const trilha = async (clinica: string, entidade: string) =>
  Number((await q<{ n: string }>('SELECT count(*)::text AS n FROM auditoria WHERE clinica_id = $1 AND entidade = $2', [clinica, entidade]))[0]!.n)
const lancamentosPedidos = () => pedidos.filter((p) => p.caminho === '/financas/lancamentos')

/** A impressão da unidade como o teste de conexão (e a rodada) a calculam. */
const impressaoDe = (id: number, documento: string) => impressoes.daUnidade('medx', String(id), documento, '0')

/** Liga o faturamento da clínica na unidade `unidade` da conta da chave `chave`. */
async function ligar(clinica: ClinicaId, chave: string, unidade: number, documento: string, conta?: string): Promise<string> {
  const s = selo.selar(clinica, 'medx', chave)
  await cA.migrate.query(
    `INSERT INTO integracoes_da_clinica
       (clinica_id, provedor, segredo_cifrado, segredo_versao, final_da_chave, impressao_da_chave,
        termo_assinado_em, termo_assinado_por, termo_versao, verificacao, verificada_em, usuario_externo_id,
        escopos, unidades_externas)
     VALUES ($1, 'medx', $2, $3, 'efgh', $4, '2026-10-01', 'Dra. X', 'v1', 'ok', now(), 'usuario-medx',
             '{agenda:read,financas:read,lancamentos:read}', 3)`,
    [clinica, s.cifrado, s.versao, selo.impressao('medx', chave)],
  )
  const e = await escolherNoMedxParaTeste(cA.migrate, clinica, { faturamento: true }, conta, {
    unidade: { id: String(unidade), impressao: impressaoDe(unidade, documento), nome: `Unidade ${unidade}` },
  })
  if (!contas.includes(e.contaDoMedxId)) contas.push(e.contaDoMedxId)
  return e.contaDoMedxId
}

/** Troca a unidade da clínica na MESMA conta (o PUT escolha do T3, com a confirmação do titular). */
const trocarUnidade = (clinica: string, unidade: number, documento: string) =>
  cA.migrate.query(
    `UPDATE integracoes_da_clinica SET unidade_externa_id = $2, impressao_da_unidade = $3, unidade_nome = $4
      WHERE clinica_id = $1`,
    [clinica, unidade, impressaoDe(unidade, documento), `Unidade ${unidade}`],
  )

const fecharCaixas = async (c: Cenario, dias: readonly string[]) => {
  for (const dia of dias) {
    await c.migrate.query(
      `INSERT INTO caixas_do_dia (clinica_id, dia, obs, fechado_por) VALUES ($1, $2, '', $3) ON CONFLICT DO NOTHING`,
      [c.clinica, dia, c.pessoas['beatriz']],
    )
  }
}
const painel = async (c: Cenario) => (await pegar(c, '/v1/painel', { periodo: 'mes' }, 'beatriz').expect(200)).body as Painel
const metaDe = async (c: Cenario, mes: string) =>
  (await pegar(c, `/v1/metas/${mes}/percentual`, {}, 'beatriz').expect(200)).body as PercentualDaMeta

/** Centavos de um texto do MedX, arredondados POR PAGAMENTO (A9) — a régua da partição. */
const centavos = (texto: string) => exigir(Dinheiro.deDecimalExterno(texto)).centavos

const TABELAS = [
  'historico_de_faturamento_externo',
  'leituras_de_faturamento_externo',
  'escolhas_inativas_do_medx',
  'catalogo_do_teste',
  'metas_de_kpi',
  'metas_do_mes',
  'caixas_do_dia',
  'integracoes_da_clinica',
]

beforeAll(async () => {
  cA = await montarCenario('medx-unidade-a')
  cB = await montarCenario('medx-unidade-b')
  A = cA.clinica as ClinicaId
  B = cB.clinica as ClinicaId
  banco = new BancoService()
  // As duas num grupo que conta para a chave (R2): só assim dividem a conta.
  const sufixo = randomBytes(4).toString('hex')
  operador = (await q<{ id: string }>(`INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', 'x') RETURNING id`, [`medx.unidade.${sufixo}`]))[0]!.id
  grupo = (await q<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Grupo unidade ${sufixo}`]))[0]!.id
  for (const clinica of [A, B]) await participarDoGrupoDeTeste(cA.migrate, clinica, grupo)
  await declararAtorSistema(cA.migrate)
})

afterAll(async () => {
  for (const t of TABELAS) await cA.migrate.query(`DELETE FROM ${t} WHERE clinica_id = ANY($1)`, [[A, B]])
  await banco.onModuleDestroy()
  await desmontarCenario(cB)
  await cA.app.close()
  await declararAtorSistema(cA.migrate)
  await apagarClinicaDeTeste(cA.migrate, A)
  await apagarClinicaDeTeste(cA.migrate, cA.outraClinica)
  await cA.migrate.query('DELETE FROM grupos WHERE id = $1', [grupo])
  await cA.migrate.query('DELETE FROM impressoes_da_conta_do_medx WHERE conta_do_medx_id = ANY ($1::uuid[])', [contas])
  await cA.migrate.query('DELETE FROM contas_do_medx WHERE id = ANY ($1::uuid[])', [contas])
  await apagarOperadorDeTeste(cA.migrate, operador)
  await cA.migrate.end()
})

let contaX: string

beforeEach(async () => {
  aos(0)
  leitor = new LeitorDoMedx(transporte)
  ritmo = semRitmo()
  pedidos.length = 0
  medx = {
    ignorarUnidade: false,
    contas: {
      [KX]: {
        unidades: [
          { id: 1, documento: DOC[1] },
          { id: 2, documento: DOC[2] },
          { id: 3, documento: DOC[3] },
          { id: -7, documento: DOC[-7] },
        ],
        lancamentos: new Map(),
      },
      [KY]: { unidades: [{ id: 1, documento: DOC_Y1 }], lancamentos: new Map() },
    },
  }
  await declararAtorSistema(cA.migrate)
  for (const t of TABELAS) await cA.migrate.query(`DELETE FROM ${t} WHERE clinica_id = ANY($1)`, [[A, B]])
  await cA.migrate.query('UPDATE clinicas SET conferencia_desde = NULL WHERE id = ANY($1)', [[A, B]])
  contaX = await ligar(A, KX, 1, DOC[1])
  await ligar(B, KX, 2, DOC[2], contaX)
  await fecharCaixas(cA, ['2026-10-20', '2026-10-21'])
  await fecharCaixas(cB, ['2026-10-20', '2026-10-21'])
})

const X = () => medx.contas[KX]!

describe('só a unidade escolhida, conferida no que volta (R6, NG-2, SG-7)', () => {
  it('a leitura confere o catálogo e pede UnidadeId = a escolhida em toda janela', async () => {
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 1 })
    expect(await ler(A)).toMatchObject({ tipo: 'ok', completa: true, pagamentos: 1 })
    const ordem = pedidos.filter((p) => p.metodo === 'GET').map((p) => p.caminho)
    expect(ordem[0]).toBe('/financas/unidades')
    const ls = lancamentosPedidos()
    expect(ls.length).toBe(5)
    for (const p of ls) expect(p.query?.['UnidadeId']).toBe('1')
  })

  it('MedX que ignora o UnidadeId: o ciclo aborta e nada é gravado (nem sobre a leitura anterior)', async () => {
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 1 })
    await ler(A)
    const antes = await linhas(A)
    X().lancamentos.set(2, { pagamento: '2026-10-20T11:00:00', valor: '500', unidade: 2 })
    medx.ignorarUnidade = true
    aos(10)
    const alertasAntes = [await alertasDeRodadaAbortada(A), await alertasDeRodadaAbortada(B)]
    expect(await ler(A)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DO_MEDX.fora_da_unidade })
    // R10.1: o Operador vê o ciclo abortado no painel, na clínica dele e só nela.
    expect([await alertasDeRodadaAbortada(A), await alertasDeRodadaAbortada(B)]).toEqual([alertasAntes[0]! + 1, alertasAntes[1]])
    expect(await linhas(A)).toEqual(antes)
    expect(await historicos(A)).toBe(0)
    expect((await integracao(A)).faturamento_ultimo_erro).toBe(MENSAGENS_DO_MEDX.fora_da_unidade)
  })

  it('unidade nula, ausente ou negativa de outra unidade: aborta, nada gravado', async () => {
    for (const [n, intruso] of ([null, 'ausente', -7] as const).entries()) {
      medx.ignorarUnidade = true
      X().lancamentos.clear()
      X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 1 })
      X().lancamentos.set(2, { pagamento: '2026-10-21T10:00:00', valor: '5', unidade: intruso })
      aos(n)
      expect(await ler(A), String(intruso)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DO_MEDX.fora_da_unidade })
      expect(await linhas(A)).toEqual([])
    }
  })

  it('a unidade que vale é a DO LANÇAMENTO: lançamento sem fatura de outra unidade também aborta', async () => {
    medx.ignorarUnidade = true
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 1 })
    X().lancamentos.set(2, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 2, faturaId: null })
    expect(await ler(A)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DO_MEDX.fora_da_unidade })
  })

  it('unidade de id negativo escolhida é lida normalmente (id com sinal)', async () => {
    await trocarUnidade(A, -7, DOC[-7])
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '12.34', unidade: -7 })
    expect(await ler(A)).toMatchObject({ tipo: 'ok', pagamentos: 1 })
    for (const p of lancamentosPedidos()) expect(p.query?.['UnidadeId']).toBe('-7')
    expect((await linhas(A)).find((l) => l.dia === '2026-10-20')).toMatchObject({ faturamento_lido: '1234' })
  })
})

describe('a rodada falha fechada e respeita o ritmo da conta (R3, SG R-1)', () => {
  it('conta não admissível (chave da conta trocada noutra clínica): não abre a chave, não fala com o MedX', async () => {
    await cA.migrate.query('UPDATE contas_do_medx SET impressao_da_chave_vigente = $2 WHERE id = $1', [contaX, 'f'.repeat(64)])
    expect(await ler(A)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DA_CONTA_DO_MEDX.pausada_pela_troca })
    expect(pedidos).toHaveLength(0)
    expect((await integracao(A)).faturamento_ultimo_erro).toBe(MENSAGENS_DA_CONTA_DO_MEDX.pausada_pela_troca)
  })

  it('o MESMO ritmo da conta para as clínicas dela: acima do limite, a rodada não fala com o MedX', async () => {
    ritmo = new RitmoDaContaDoMedx({ espacoMs: 0, porMinuto: 1, porHora: 100 })
    expect(await ler(A)).toMatchObject({ tipo: 'ok' })
    const depoisDeA = pedidos.length
    expect(await ler(B)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DA_CONTA_DO_MEDX.limite_da_rodada })
    expect(pedidos.length).toBe(depoisDeA)
  })
})

describe('o documento da unidade mudou no MedX (R4, NG-1-v2)', () => {
  it('a rodada pausa: junta a impressão nova à conta, a escolha sai, nada é lido — e nada de impressão ou documento vaza', async () => {
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 1 })
    const logs: string[] = []
    const espias = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    for (const e of espias) e.mockImplementation((...xs: unknown[]) => void logs.push(xs.map(String).join(' ')))
    const novoDocumento = '44.444.444/0001-44'
    try {
      X().unidades[0] = { id: 1, documento: novoDocumento }
      expect(await ler(A)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DA_CONTA_DO_MEDX.confira_a_escolha })
    } finally {
      for (const e of espias) e.mockRestore()
    }
    expect(lancamentosPedidos()).toHaveLength(0)
    expect(await linhas(A)).toEqual([])
    expect(await integracao(A)).toMatchObject({
      escolha_id: null,
      unidade_externa_id: null,
      faturamento_ligado: false,
      ultimo_erro: MENSAGENS_DA_CONTA_DO_MEDX.confira_a_escolha,
      faturamento_ultimo_erro: MENSAGENS_DA_CONTA_DO_MEDX.confira_a_escolha,
      conta_do_medx_id: contaX,
    })
    // R1: a impressão nova ficou na MESMA conta.
    const nova = impressaoDe(1, novoDocumento)
    expect(await q('SELECT conta_do_medx_id FROM impressoes_da_conta_do_medx WHERE impressao_da_unidade = $1', [nova])).toEqual([
      { conta_do_medx_id: contaX },
    ])
    // SG-13: nenhuma trilha, log ou erro com impressão ou documento.
    const auditoria = JSON.stringify(await q('SELECT de, para, motivo FROM auditoria WHERE clinica_id = $1', [A]))
    const estado = JSON.stringify(await integracao(A))
    for (const proibido of [nova, impressaoDe(1, DOC[1]), novoDocumento, '44444444000144', DOC[1], '11111111000111']) {
      expect(auditoria).not.toContain(proibido)
      expect(estado).not.toContain(proibido)
      expect(logs.join('\n')).not.toContain(proibido)
    }
    // A outra clínica da conta continua lendo a unidade dela.
    X().lancamentos.set(2, { pagamento: '2026-10-20T10:00:00', valor: '20', unidade: 2 })
    expect(await ler(B)).toMatchObject({ tipo: 'ok', pagamentos: 1 })
  })
})

describe('a unidade sem documento (ADR 2026-12-03-unidade-sem-documento-do-medx)', () => {
  const escolherGeral = (impressao: string) =>
    cA.migrate.query(
      `UPDATE integracoes_da_clinica SET unidade_externa_id = 5, impressao_da_unidade = $2, unidade_nome = 'Geral' WHERE clinica_id = $1`,
      [A, impressao],
    )

  it('a "Geral" escolhida com a impressão ANTIGA confere: a rodada lê, não pausa, e a escolha fica', async () => {
    X().unidades.push({ id: 5, documento: '' })
    await escolherGeral(impressoes.daUnidadeSemDocumentoAntiga('medx', '5'))
    const escolha = (await integracao(A)).escolha_id
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 5 })
    expect(await ler(A)).toMatchObject({ tipo: 'ok', pagamentos: 1 })
    expect(await integracao(A)).toMatchObject({ escolha_id: escolha, faturamento_ligado: true, faturamento_ultimo_erro: '' })
  })

  it('a "Geral" escolhida com a impressão de hoje (com o usuário do MedX gravado pelo teste) confere', async () => {
    X().unidades.push({ id: 5, documento: '' })
    await escolherGeral(impressoes.daUnidade('medx', '5', null, 'usuario-medx'))
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '10', unidade: 5 })
    expect(await ler(A)).toMatchObject({ tipo: 'ok', pagamentos: 1 })
  })
})

describe('duas clínicas, duas unidades, e o que não é de nenhuma (NG-6, teste 13)', () => {
  it('A + B = conta − sem unidade − não escolhidas, centavo a centavo, pela resposta dos Indicadores', async () => {
    const conta: [number, Lanc][] = [
      [1, { pagamento: '2026-10-20T10:00:00', valor: '33.3350', unidade: 1 }],
      [2, { pagamento: '2026-10-20T11:00:00', valor: '66.6650', unidade: 2 }],
      [3, { pagamento: '2026-10-20T12:00:00', valor: '10.00', unidade: null }],
      [4, { pagamento: '2026-10-21T09:00:00', valor: '0.005', unidade: 1 }],
      [5, { pagamento: '2026-10-21T10:00:00', valor: '50.00', unidade: 3 }],
      [6, { pagamento: '2026-10-21T11:00:00', valor: '7.00', unidade: 'ausente' }],
      [7, { pagamento: '2026-10-21T12:00:00', valor: '19.995', unidade: 2 }],
    ]
    for (const [id, l] of conta) X().lancamentos.set(id, l)
    expect(await ler(A)).toMatchObject({ tipo: 'ok', pagamentos: 2 })
    expect(await ler(B)).toMatchObject({ tipo: 'ok', pagamentos: 2 })

    const [pa, pb] = [(await painel(cA)).medx!, (await painel(cB)).medx!]
    const a = BigInt(pa.faturamentoNoMedx!)
    const b = BigInt(pb.faturamentoNoMedx!)
    const soma = (f: (l: Lanc) => boolean) => conta.filter(([, l]) => f(l)).reduce((s, [, l]) => s + centavos(l.valor), 0n)
    const total = soma(() => true)
    const semUnidade = soma((l) => l.unidade === null || l.unidade === 'ausente')
    const naoEscolhidas = soma((l) => l.unidade === 3)
    expect(a + b).toBe(total - semUnidade - naoEscolhidas)
    // 33,3350 → 33,34 e 0,005 → 0,01 (A); 66,6650 → 66,67 e 19,995 → 20,00 (B).
    expect([a, b]).toEqual([3335n, 8667n])
    expect([pa.leituraIncompleta, pb.leituraIncompleta]).toEqual([false, false])
    // Junto do selo: qual unidade, e desde quando (R6, NG-4).
    expect(pa.unidadeDoMedx).toEqual({ nome: 'Unidade 1', desde: expect.any(String) })
    expect(pb.unidadeDoMedx).toEqual({ nome: 'Unidade 2', desde: expect.any(String) })
  })
})

describe('trocar de unidade (R6, NG-3, NG-4)', () => {
  it('troca para unidade sem pagamento: relê tudo, grava zeros, não cai na trava de vazio, e o número velho sai da tela', async () => {
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '100', unidade: 1 })
    await ler(A)
    expect((await painel(cA)).medx!.faturamentoNoMedx).toBe('10000')
    const escolhaVelha = (await integracao(A)).escolha_id
    await trocarUnidade(A, 3, DOC[3])
    const escolhaNova = (await integracao(A)).escolha_id!
    expect(escolhaNova).not.toBe(escolhaVelha)

    aos(10)
    expect(await ler(A)).toMatchObject({ tipo: 'ok', completa: true, pagamentos: 0 })
    const ls = await linhas(A)
    // As linhas da escolha velha FICAM (sem DELETE); a nova tem as suas, todas zero.
    expect(ls.filter((l) => l.escolha_id === escolhaVelha).some((l) => l.faturamento_lido === '10000')).toBe(true)
    expect(ls.filter((l) => l.escolha_id === escolhaNova).every((l) => l.faturamento_lido === '0')).toBe(true)
    const p = (await painel(cA)).medx!
    expect(p.faturamentoNoMedx).toBe('0')
    expect(p.leituraIncompleta).toBe(false)
    expect(p.unidadeDoMedx.nome).toBe('Unidade 3')
    expect(JSON.stringify(p)).not.toContain('10000')
  })

  it('corrida: a troca acontece no meio da leitura — "superada", nada gravado, releitura intacta, e a próxima é a completa', async () => {
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '100', unidade: 1 })
    X().lancamentos.set(2, { pagamento: '2026-10-20T10:00:00', valor: '30', unidade: 3 })
    await ler(A)
    const antes = await integracao(A)
    const linhasAntes = await linhas(A)
    medx.aoLerLancamentos = async () => {
      await trocarUnidade(A, 3, DOC[3])
    }
    aos(10)
    expect(await ler(A)).toEqual({ tipo: 'superada' })
    const depois = await integracao(A)
    expect(depois.escolha_id).not.toBe(antes.escolha_id)
    expect(depois.faturamento_releitura_em).toEqual(antes.faturamento_releitura_em)
    expect(depois.faturamento_escolha_lida).toBe(antes.escolha_id)
    expect(await linhas(A)).toEqual(linhasAntes)

    aos(20)
    expect(await ler(A)).toMatchObject({ tipo: 'ok', completa: true, pagamentos: 1 })
    expect((await painel(cA)).medx!.faturamentoNoMedx).toBe('3000')
  })

  it('dias de mais de 13 meses: a primeira leitura depois da troca vai até o dia mais antigo gravado, e nada da unidade velha conta', async () => {
    const velha = (await integracao(A)).escolha_id!
    // 15 meses antes: gravado pela unidade 1 (de uma leitura antiga).
    await cA.migrate.query(
      `INSERT INTO leituras_de_faturamento_externo
         (clinica_id, provedor, dia, faturamento_lido, faturamento_exato, quantidade_de_pagamentos, lido_em, leitura_id, escolha_id, unidade_externa_id)
       VALUES ($1, 'medx', '2025-07-10', 99999, 9999900, 1, $2, gen_random_uuid(), $3, 1)`,
      [A, AGORA, velha],
    )
    X().lancamentos.set(1, { pagamento: '2025-07-10T10:00:00', valor: '12.34', unidade: 3 })
    await trocarUnidade(A, 3, DOC[3])
    expect(await ler(A)).toMatchObject({ tipo: 'ok', completa: true, pagamentos: 1 })
    expect(lancamentosPedidos()[0]!.query?.['PagamentoInicio']).toBe('2025-07-09T00:00:00')

    const julho = await banco.comoIntegracoes(A, (c) => faturamentoLidoDoMedx(c, A, '2025-07-01', '2025-07-31', HOJE))
    expect(julho!.porDia.get('2025-07-10')!.faturamento.centavos).toBe(1234n)
    // 01–09/07 nunca foram lidos pela unidade 3: "não lido", nunca o número da 1.
    expect(julho!.porDia.has('2025-07-09')).toBe(false)
    expect(julho!.coberturaCompleta).toBe(false)
    expect([...julho!.porDia.values()].some((d) => d.faturamento.centavos === 99999n)).toBe(false)
  })

  it('meta de mês fechado medida pelo MedX: o da unidade 1, `null` entre a troca e a releitura, depois o da unidade 3', async () => {
    await cA.migrate.query("UPDATE integracoes_da_clinica SET meta_medida_por = 'medx' WHERE clinica_id = $1", [A])
    X().lancamentos.set(1, { pagamento: '2026-09-15T10:00:00', valor: '100.00', unidade: 1 })
    X().lancamentos.set(2, { pagamento: '2026-09-15T11:00:00', valor: '40.00', unidade: 3 })
    await ler(A)
    await botar(cA, '/v1/metas/2026-09', { valor: '20000' }, 'beatriz').expect(200)
    expect(await metaDe(cA, '2026-09')).toMatchObject({ medidaPor: 'medx', medido: '10000', percentual: 50 })

    await trocarUnidade(A, 3, DOC[3])
    // Entre a troca e a releitura: nunca o percentual da unidade velha, nunca 0%.
    const entre = await metaDe(cA, '2026-09')
    expect(entre).toMatchObject({ medidaPor: 'medx', medido: null, percentual: null, unidadeDoMedx: { nome: 'Unidade 3' } })
    expect((await painel(cA)).medx).toMatchObject({ leituraIncompleta: true, faturamentoNoMedx: '0', lidoEm: null })

    aos(10)
    expect(await ler(A)).toMatchObject({ tipo: 'ok', completa: true })
    expect(await metaDe(cA, '2026-09')).toMatchObject({ medidaPor: 'medx', medido: '4000', percentual: 20 })
    // A trilha tem o de → para da unidade.
    const trocas = await q<{ de: string | null; para: string | null }>(
      `SELECT de->>'unidade_externa_id' AS de, para->>'unidade_externa_id' AS para FROM auditoria
        WHERE clinica_id = $1 AND entidade = 'integracoes_da_clinica'
          AND (de->>'unidade_externa_id') IS DISTINCT FROM (para->>'unidade_externa_id') AND de IS NOT NULL`,
      [A],
    )
    expect(trocas).toContainEqual({ de: '1', para: '3' })
  })

  it('três leituras iguais depois da troca: nenhuma linha nova, nenhum histórico, nenhuma trilha nova', async () => {
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '100', unidade: 1 })
    X().lancamentos.set(2, { pagamento: '2026-10-21T10:00:00', valor: '25', unidade: 3 })
    await ler(A)
    await trocarUnidade(A, 3, DOC[3])
    aos(5)
    await ler(A)
    const [ls, h, t] = [await linhas(A), await historicos(A), await trilha(A, 'leituras_de_faturamento_externo')]
    for (const minutos of [15, 25, 35]) {
      aos(minutos)
      expect(await ler(A)).toMatchObject({ tipo: 'ok', completa: false })
    }
    expect(await linhas(A)).toEqual(ls)
    expect(await historicos(A)).toBe(h)
    expect(await trilha(A, 'leituras_de_faturamento_externo')).toBe(t)
  })
})

describe('a unidade 1 da conta X e depois a unidade 1 da conta Y (NG-8)', () => {
  it('nenhum centavo de X nos Indicadores, cobertura "incompleta" até a releitura, e Y sem pagamento não cai na trava de vazio', async () => {
    await cA.migrate.query("UPDATE integracoes_da_clinica SET meta_medida_por = 'medx' WHERE clinica_id = $1", [A])
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '123.45', unidade: 1 })
    X().lancamentos.set(2, { pagamento: '2026-09-15T10:00:00', valor: '678.90', unidade: 1 })
    await ler(A)
    await botar(cA, '/v1/metas/2026-09', { valor: '100000' }, 'beatriz').expect(200)
    expect((await painel(cA)).medx!.faturamentoNoMedx).toBe('12345')

    // A chave de outra conta, colada de novo (o painel esquece a conta), e a
    // unidade 1 DELA escolhida: o mesmo id, outra unidade.
    const s = selo.selar(A, 'medx', KY)
    await cA.migrate.query(
      `UPDATE integracoes_da_clinica SET segredo_cifrado = $2, segredo_versao = $3, impressao_da_chave = $4,
              conta_do_medx_id = NULL, unidade_externa_id = NULL, unidade_nome = NULL, unidade_cidade = NULL, impressao_da_unidade = NULL,
              setor_id = NULL, setor_nome = NULL, faturamento_ligado = false, agenda_ligada = false
        WHERE clinica_id = $1`,
      [A, s.cifrado, s.versao, selo.impressao('medx', KY)],
    )
    const y = await escolherNoMedxParaTeste(cA.migrate, A, { faturamento: true }, undefined, {
      unidade: { id: '1', impressao: impressaoDe(1, DOC_Y1), nome: 'Unidade 1 de Y' },
    })
    contas.push(y.contaDoMedxId)
    expect((await integracao(A)).unidade_externa_id).toBe('1')

    // 1. Antes da releitura: nenhum centavo de X, e a cobertura é "incompleta".
    const antes = (await painel(cA)).medx!
    expect(antes).toMatchObject({ faturamentoNoMedx: '0', leituraIncompleta: true, lidoEm: null })
    expect(JSON.stringify(antes)).not.toContain('12345')
    const meta = await metaDe(cA, '2026-09')
    expect(meta).toMatchObject({ medido: null, percentual: null })
    expect(JSON.stringify(meta)).not.toContain('67890')

    // 2. A releitura completa, com Y sem pagamento nenhum: zero, sem a trava.
    aos(10)
    expect(await ler(A)).toMatchObject({ tipo: 'ok', completa: true, pagamentos: 0 })
    expect((await integracao(A)).faturamento_ultimo_erro).toBe('')
    const depois = (await painel(cA)).medx!
    expect(depois).toMatchObject({ faturamentoNoMedx: '0', leituraIncompleta: false, unidadeDoMedx: { nome: 'Unidade 1 de Y' } })
    expect(JSON.stringify(depois)).not.toContain('12345')
    expect(await metaDe(cA, '2026-09')).toMatchObject({ medido: '0', percentual: 0 })
  })

  it('a releitura pendente deixa a meta `null` mesmo sem nenhum dia que conte (I-9 sem caixa fechado), nunca 0%', async () => {
    await cA.migrate.query("UPDATE integracoes_da_clinica SET meta_medida_por = 'medx' WHERE clinica_id = $1", [A])
    await cA.migrate.query('DELETE FROM caixas_do_dia WHERE clinica_id = $1', [A])
    await cA.migrate.query("UPDATE clinicas SET conferencia_desde = '2026-10-01' WHERE id = $1", [A])
    X().lancamentos.set(1, { pagamento: '2026-10-20T10:00:00', valor: '50', unidade: 1 })
    await ler(A)
    await botar(cA, '/v1/metas/2026-10', { valor: '100000' }, 'beatriz').expect(200)
    // Lida inteira e nenhum dia com caixa: nada conta ainda (a régua de sempre).
    expect(await metaDe(cA, '2026-10')).toMatchObject({ medido: '0', percentual: 0 })
    await trocarUnidade(A, 3, DOC[3])
    expect(await metaDe(cA, '2026-10')).toMatchObject({ medido: null, percentual: null })
  })
})
