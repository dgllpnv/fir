import { randomUUID } from 'node:crypto'
import type { UsuarioDeGestaoPublico } from '@fir/contracts'
import { ROTEIRO, RelogioFixo, VERSAO_DO_ROTEIRO, type Pergunta } from '@fir/domain'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BancoService } from '../../banco/banco.service'
import { declararAtorSistema } from '../../banco/limpeza-de-teste'
import {
  BriefingConcluido,
  BriefingInvalido,
  BriefingNaoEncontrado,
  BriefingService,
  ReaplicacaoSemBase,
  programaPadrao,
} from './briefing.service'

/**
 * **O briefing gravado, contra Postgres real.** O isolamento é o da RLS de
 * verdade (papel `fir_carteira`, sessão de outro grupo). "Hoje" é segunda,
 * 30/11/2026, no fuso da Firmare.
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'

const codigo = `brf${Date.now()}`

let migrate: pg.Client
let banco: BancoService
let servico: BriefingService
let grupoA: string
let grupoB: string
let geral: UsuarioDeGestaoPublico
let doA: UsuarioDeGestaoPublico
let doB: UsuarioDeGestaoPublico

async function usuarioDeGestao(
  nome: string,
  escopo: 'geral' | 'grupo',
  grupoId: string | null,
  carteira: UsuarioDeGestaoPublico['carteira'] = 'todos',
): Promise<UsuarioDeGestaoPublico> {
  const usuario = `${nome}.${codigo}`
  const r = await migrate.query<{ id: string }>(
    `INSERT INTO usuarios_gestao (usuario, nome, senha_hash, escopo, grupo_id) VALUES ($1, $2, 'x', $3, $4) RETURNING id`,
    [usuario, nome, escopo, grupoId],
  )
  return {
    id: r.rows[0]!.id,
    usuario,
    nome,
    escopo,
    grupoId,
    senhaProvisoria: false,
    valores: false,
    carteira,
    modulos: [],
    administrar: escopo === 'geral',
    setor: null,
    funcao: null,
    telefone: null,
  }
}

async function cliente(grupo: string, extra: { produto?: string; area?: string | null; responsavel?: string | null } = {}): Promise<string> {
  const r = await migrate.query<{ id: string }>(
    `INSERT INTO clientes_carteira (grupo_id, nome, produto, area_foco, responsavel_usuario_gestao_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [grupo, `Cliente ${randomUUID().slice(0, 6)}`, extra.produto ?? 'Consultoria', extra.area ?? null, extra.responsavel ?? null],
  )
  return r.rows[0]!.id
}

const niveis = ROTEIRO.filter((b) => b.pilar !== undefined)
  .flatMap((b) => b.perguntas)
  .filter((p): p is Pergunta & { tipo: 'nivel' } => p.tipo === 'nivel')

const trilhaDe = async (entidadeId: string) =>
  (
    await migrate.query<{ acao: string; para: unknown }>(
      `SELECT acao, para FROM auditoria_do_painel WHERE entidade = 'briefing_carteira' AND entidade_id = $1 ORDER BY id`,
      [entidadeId],
    )
  ).rows

beforeAll(async () => {
  migrate = new pg.Client({ connectionString: URL_MIG })
  await migrate.connect()
  await declararAtorSistema(migrate)
  banco = new BancoService()
  servico = new BriefingService(banco, new RelogioFixo(new Date('2026-11-30T15:00:00Z')))
  const grupo = async (n: string) =>
    (await migrate.query<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`${n} ${codigo}`])).rows[0]!.id
  grupoA = await grupo('A')
  grupoB = await grupo('B')
  geral = await usuarioDeGestao('geral', 'geral', null)
  doA = await usuarioDeGestao('doa', 'grupo', grupoA)
  doB = await usuarioDeGestao('dob', 'grupo', grupoB)
})

afterAll(async () => {
  await migrate.end()
})

describe('o programa de partida', () => {
  it('segue a área de foco e o produto, como no protótipo', () => {
    expect(programaPadrao('Gestão', 'Consultoria')).toBe('Gestão')
    expect(programaPadrao(null, 'Programa de Gestão FIR')).toBe('Gestão')
    expect(programaPadrao('Financeiro', 'Consultoria')).toBe('Financeiro')
    expect(programaPadrao('Pessoas', 'Consultoria')).toBe('Operações')
    expect(programaPadrao(null, 'Consultoria')).toBe('Comercial')
  })
})

describe('iniciar', () => {
  it('cria o briefing inicial com o dia do servidor e a versão do roteiro; repetir devolve o mesmo', async () => {
    const c = await cliente(grupoA, { area: 'Gestão' })
    const a = (await servico.iniciar(doA, c, {})).briefing
    expect(a).toMatchObject({
      tipo: 'inicial',
      titulo: 'Briefing inicial',
      programa: 'Gestão',
      dia: '2026-11-30',
      status: 'em_andamento',
      versao: VERSAO_DO_ROTEIRO,
      conduzidoPor: 'doa',
      respostas: {},
      pendentes: 0,
      indiceDoMapa: null,
      base: null,
      reaplicacaoMaisRecenteId: null,
    })
    expect(a.progresso.tratadas).toBe(0)
    expect(a.progresso.total).toBeGreaterThan(40)

    const [b, d] = await Promise.all([servico.iniciar(doA, c, { programa: 'Comercial' }), servico.iniciar(geral, c, {})])
    expect(b.briefing.id).toBe(a.id)
    expect(d.briefing.id).toBe(a.id)
    expect(b.briefing.programa).toBe('Gestão')
    const n = await migrate.query('SELECT 1 FROM briefings_carteira WHERE cliente_carteira_id = $1', [c])
    expect(n.rows.length).toBe(1)
    expect((await trilhaDe(a.id)).filter((t) => t.acao === 'criou').length).toBe(1)
  })

  it('o programa escolhido na criação vale', async () => {
    const c = await cliente(grupoA)
    expect((await servico.iniciar(doA, c, { programa: 'Financeiro' })).briefing.programa).toBe('Financeiro')
  })
})

describe('salvar durante a digitação', () => {
  it('mescla só o que veio, apaga com null, e devolve progresso, pendências e índice', async () => {
    const c = await cliente(grupoA, { area: 'Gestão' })
    const { id } = (await servico.iniciar(doA, c, {})).briefing
    const n0 = niveis[0]!

    const r1 = await servico.salvar(doA, id, {
      respostas: { responsavel_nome: 'Ana Lima', [n0.id]: n0.op[1], [`${n0.id}__nota`]: 'sem meta escrita' },
      situacoes: { nascimento: 'depois', whats_dona: 'na' },
    })
    expect(r1.progresso.tratadas).toBe(3)
    expect(r1.pendentes).toBe(1)
    expect(r1.indiceDoMapa).toBe(33)

    const r2 = await servico.salvar(doA, id, { respostas: { formacao: 'Medicina, 2005', responsavel_nome: null }, quem: { nascimento: 'firmare' } })
    expect(r2.progresso.tratadas).toBe(3)

    const lido = (await servico.ler(doA, id)).briefing
    expect(lido.respostas).toEqual({ formacao: 'Medicina, 2005', [n0.id]: n0.op[1], [`${n0.id}__nota`]: 'sem meta escrita' })
    expect(lido.situacoes).toEqual({ nascimento: 'depois', whats_dona: 'na' })
    // "Depois" marcado pela primeira vez assume a cliente; a troca explícita vale.
    expect(lido.quem).toEqual({ nascimento: 'firmare' })

    await servico.salvar(doA, id, { situacoes: { nascimento: null }, respostas: { [n0.id]: '' } })
    const depois = (await servico.ler(doA, id)).briefing
    expect(depois.situacoes).toEqual({ whats_dona: 'na' })
    expect(depois.respostas[n0.id]).toBeUndefined()
    expect(depois.indiceDoMapa).toBeNull()
  })

  it('duas gravações ao mesmo tempo não perdem resposta uma da outra', async () => {
    const c = await cliente(grupoA)
    const { id } = (await servico.iniciar(doA, c, {})).briefing
    await Promise.all([
      servico.salvar(doA, id, { respostas: { responsavel_nome: 'Ana' } }),
      servico.salvar(geral, id, { respostas: { formacao: 'Medicina' } }),
      servico.salvar(doA, id, { respostas: { tempo_clinica: '8 anos' } }),
    ])
    expect((await servico.ler(doA, id)).briefing.respostas).toEqual({
      responsavel_nome: 'Ana',
      formacao: 'Medicina',
      tempo_clinica: '8 anos',
    })
  })

  it('recusa pergunta fora do roteiro e opção que o roteiro não tem, sem gravar nada', async () => {
    const c = await cliente(grupoA, { area: 'Gestão' })
    const { id } = (await servico.iniciar(doA, c, {})).briefing
    const n0 = niveis[0]!
    const casos = [
      { respostas: { filhos: 'dois' } },
      { respostas: { __proto__x: 'a' } },
      { respostas: { [n0.id]: 'uma opção inventada' } },
      { respostas: { responsavel_nome: ['lista', 'onde é texto'] } },
      { respostas: { pessoas_por_funcao: 'texto onde é lista' } },
      { respostas: { nascimento: '02/05/1980' } },
      { respostas: { responsavel_nome__nota: 'nota em pergunta que não é de nível' } },
      { situacoes: { inexistente: 'depois' as const } },
      { quem: { inexistente: 'firmare' as const } },
      { respostas: { responsavel_nome: 'ok', filhos: 'junto' } },
    ]
    for (const dados of casos) await expect(servico.salvar(doA, id, dados)).rejects.toBeInstanceOf(BriefingInvalido)
    expect((await servico.ler(doA, id)).briefing.respostas).toEqual({})
  })

  it('a trilha guarda o fato, nunca a resposta', async () => {
    const c = await cliente(grupoA)
    const { id } = (await servico.iniciar(doA, c, {})).briefing
    await servico.salvar(doA, id, { respostas: { gosta_delegar: 'TEXTO-QUE-NAO-PODE-VAZAR' } })
    await servico.mudarStatus(doA, id, true)
    await servico.ler(doA, id)
    const tudo = await migrate.query<{ t: string }>(
      `SELECT coalesce(de::text, '') || coalesce(para::text, '') || coalesce(motivo, '') AS t
         FROM auditoria_do_painel WHERE entidade_id IN ($1, $2)`,
      [id, c],
    )
    expect(tudo.rows.length).toBeGreaterThan(0)
    for (const l of tudo.rows) expect(l.t).not.toContain('TEXTO-QUE-NAO-PODE-VAZAR')
    expect((await trilhaDe(id)).map((t) => t.acao)).toEqual(['criou', 'alterou', 'acessou'])
  })
})

describe('concluir e reabrir', () => {
  it('concluído não aceita resposta; reaberto volta a aceitar; repetir não duplica a trilha', async () => {
    const c = await cliente(grupoA)
    const { id } = (await servico.iniciar(doA, c, {})).briefing
    expect((await servico.mudarStatus(doA, id, true)).briefing.status).toBe('concluido')
    expect((await servico.mudarStatus(doA, id, true)).briefing.status).toBe('concluido')
    await expect(servico.salvar(doA, id, { respostas: { responsavel_nome: 'Ana' } })).rejects.toBeInstanceOf(BriefingConcluido)
    expect((await servico.mudarStatus(doA, id, false)).briefing.status).toBe('em_andamento')
    await servico.salvar(doA, id, { respostas: { responsavel_nome: 'Ana' } })
    expect((await trilhaDe(id)).filter((t) => t.acao === 'alterou').length).toBe(2)
  })
})

describe('reaplicar o mapa', () => {
  it('cria a reaplicação com a base, só dos pilares, e a lista traz as duas', async () => {
    const c = await cliente(grupoA, { area: 'Gestão' })
    const base = (await servico.iniciar(doA, c, {})).briefing
    await servico.salvar(doA, base.id, { respostas: Object.fromEntries(niveis.map((p) => [p.id, p.op[1]])) })

    const reap = (await servico.reaplicar(doA, base.id)).briefing
    expect(reap).toMatchObject({ tipo: 'reaplicacao', titulo: 'Reaplicação do mapa', programa: 'Gestão', baseId: base.id })
    expect(reap.base?.id).toBe(base.id)
    expect(Object.keys(reap.base?.respostas ?? {}).length).toBe(niveis.length)
    expect(reap.progresso.total).toBe(ROTEIRO.filter((b) => b.pilar).flatMap((b) => b.perguntas).length)

    await servico.salvar(doA, reap.id, { respostas: Object.fromEntries(niveis.map((p) => [p.id, p.op[3]])) })
    await expect(servico.salvar(doA, reap.id, { programa: 'Comercial' })).rejects.toBeInstanceOf(BriefingInvalido)
    await expect(servico.reaplicar(doA, reap.id)).rejects.toBeInstanceOf(ReaplicacaoSemBase)

    const lista = (await servico.listar(doA, c)).briefings
    expect(lista.map((b) => [b.tipo, b.indiceDoMapa]).sort()).toEqual([
      ['inicial', 33],
      ['reaplicacao', 100],
    ])
    expect((await servico.ler(doA, base.id)).briefing.reaplicacaoMaisRecenteId).toBe(reap.id)
  })

  it('só a partir do briefing inicial do programa Gestão', async () => {
    const c = await cliente(grupoA)
    const { id } = (await servico.iniciar(doA, c, { programa: 'Comercial' })).briefing
    await expect(servico.reaplicar(doA, id)).rejects.toBeInstanceOf(ReaplicacaoSemBase)
  })
})

describe('isolamento', () => {
  it('outro grupo não lê, não lista, não inicia, não salva e não conclui: tudo "não encontrado"', async () => {
    const c = await cliente(grupoA)
    const { id } = (await servico.iniciar(doA, c, {})).briefing
    await servico.salvar(doA, id, { respostas: { responsavel_nome: 'Ana' } })
    for (const f of [
      () => servico.ler(doB, id),
      () => servico.listar(doB, c),
      () => servico.iniciar(doB, c, {}),
      () => servico.salvar(doB, id, { respostas: { responsavel_nome: 'invasor' } }),
      () => servico.mudarStatus(doB, id, true),
      () => servico.reaplicar(doB, id),
    ]) {
      await expect(f()).rejects.toBeInstanceOf(BriefingNaoEncontrado)
    }
    expect((await servico.ler(geral, id)).briefing.respostas).toEqual({ responsavel_nome: 'Ana' })
  })

  it('"só a minha carteira": quem só vê os próprios clientes não alcança o briefing de cliente alheio', async () => {
    const restrito = await usuarioDeGestao('restrito', 'grupo', grupoA, 'minha')
    const meu = await cliente(grupoA, { responsavel: restrito.id })
    const alheio = await cliente(grupoA, { responsavel: doA.id })
    const doAlheio = (await servico.iniciar(doA, alheio, {})).briefing
    await expect(servico.ler(restrito, doAlheio.id)).rejects.toBeInstanceOf(BriefingNaoEncontrado)
    await expect(servico.listar(restrito, alheio)).rejects.toBeInstanceOf(BriefingNaoEncontrado)
    await expect(servico.salvar(restrito, doAlheio.id, { respostas: { responsavel_nome: 'x' } })).rejects.toBeInstanceOf(
      BriefingNaoEncontrado,
    )
    expect((await servico.iniciar(restrito, meu, {})).briefing.status).toBe('em_andamento')
  })

  it('id que não existe é "não encontrado"', async () => {
    await expect(servico.ler(doA, randomUUID())).rejects.toBeInstanceOf(BriefingNaoEncontrado)
  })

  it('o papel da aplicação da clínica (fir_app) não tem acesso à tabela', async () => {
    const r = await migrate.query<{ pode: boolean }>(
      `SELECT has_table_privilege('fir_app', 'briefings_carteira', 'SELECT') AS pode`,
    )
    expect(r.rows[0]?.pode).toBe(false)
  })
})
