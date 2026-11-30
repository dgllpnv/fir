import type {
  BriefingCompleto,
  BriefingNaLista,
  BriefingSaida,
  BriefingSalvoSaida,
  BriefingsDoClienteSaida,
  IniciarBriefingEntrada,
  SalvarBriefingEntrada,
  UsuarioDeGestaoPublico,
} from '@fir/contracts'
import {
  PROGRAMAS,
  ROTEIRO,
  SIM_NAO,
  SUFIXO_DA_NOTA,
  VERSAO_DO_ROTEIRO,
  diaCivil,
  ehIdDePergunta,
  ehPrograma,
  mapaDeMaturidade,
  pendentesDoBriefing,
  progressoDoBriefing,
  respostaVazia,
  responsavelImpostoPeloPerfil,
  type ConteudoDoBriefing,
  type Pergunta,
  type Programa,
  type QuemRespondeDepois,
  type SituacaoDaPergunta,
} from '@fir/domain'
import { Inject, Injectable } from '@nestjs/common'
import type pg from 'pg'
import { BancoService } from '../../banco/banco.service'
import { RELOGIO, type Relogio } from '../../comum/relogio'
import { FUSO_DA_CARTEIRA } from '../fuso-da-carteira'

type Sessao = UsuarioDeGestaoPublico
/** Como a resposta sai do JSON do banco e do contrato: lista mutável. */
type RespostaGravada = string | string[]

/** Erros do módulo, como classes que o controlador traduz. Nenhum ecoa o que veio. */
export class BriefingNaoEncontrado extends Error {}
export class BriefingConcluido extends Error {}
export class BriefingInvalido extends Error {}
export class ReaplicacaoSemBase extends Error {}

type Linha = {
  id: string
  cliente_carteira_id: string
  grupo_id: string
  tipo: 'inicial' | 'reaplicacao'
  base_id: string | null
  programa: string
  dia: string
  status: 'em_andamento' | 'concluido'
  versao_do_roteiro: string
  respostas: Record<string, RespostaGravada>
  situacoes: Record<string, SituacaoDaPergunta>
  quem: Record<string, QuemRespondeDepois>
  conduzido_por: string | null
  nome_do_cliente: string
  responsavel_usuario_gestao_id: string | null
}

const COLUNAS = `b.id, b.cliente_carteira_id, b.grupo_id, b.tipo, b.base_id, b.programa, b.dia::text AS dia, b.status,
  b.versao_do_roteiro, b.respostas, b.situacoes, b.quem, u.nome AS conduzido_por, c.nome AS nome_do_cliente,
  c.responsavel_usuario_gestao_id`
const DE = `FROM briefings_carteira b
  JOIN clientes_carteira c ON c.id = b.cliente_carteira_id AND c.excluido_em IS NULL
  LEFT JOIN usuarios_gestao u ON u.id = b.por_usuario_gestao_id`

const PERGUNTAS: ReadonlyMap<string, Pergunta> = new Map(ROTEIRO.flatMap((b) => b.perguntas).map((p) => [p.id, p]))

const programaDe = (v: string): Programa => (ehPrograma(v) ? v : 'Comercial')

const conteudoDe = (l: Linha): ConteudoDoBriefing => ({
  tipo: l.tipo,
  programa: programaDe(l.programa),
  respostas: l.respostas,
  situacoes: l.situacoes,
  quem: l.quem,
})

function numerosDe(c: ConteudoDoBriefing): BriefingSalvoSaida {
  return {
    progresso: progressoDoBriefing(c),
    pendentes: pendentesDoBriefing(c).length,
    indiceDoMapa: c.programa === 'Gestão' ? mapaDeMaturidade(c.respostas).indice : null,
  }
}

function naLista(l: Linha): BriefingNaLista {
  return {
    id: l.id,
    titulo: l.tipo === 'reaplicacao' ? 'Reaplicação do mapa' : 'Briefing inicial',
    tipo: l.tipo,
    baseId: l.base_id,
    programa: programaDe(l.programa),
    dia: l.dia,
    status: l.status,
    conduzidoPor: l.conduzido_por,
    ...numerosDe(conteudoDe(l)),
  }
}

/** O programa de partida, pela área de foco e pelo produto do cliente (`programaPadrao`, L2205). */
export function programaPadrao(areaFoco: string | null, produto: string): Programa {
  const a = areaFoco ?? ''
  if (a === 'Gestão' || /Gestão FIR/.test(produto)) return 'Gestão'
  const igual = PROGRAMAS.find((p) => p === a)
  if (igual) return igual
  if (a === 'Processos' || a === 'Pessoas') return 'Operações'
  return 'Comercial'
}

/**
 * A resposta que pode ser gravada para UMA pergunta, ou `null` para apagar.
 * Escolha fechada só aceita opção do roteiro: é dela que sai a nota do Mapa.
 */
function respostaAceita(id: string, valor: RespostaGravada | null): RespostaGravada | null {
  if (id.endsWith(SUFIXO_DA_NOTA)) {
    const dona = PERGUNTAS.get(id.slice(0, -SUFIXO_DA_NOTA.length))
    if (dona?.tipo !== 'nivel') throw new BriefingInvalido()
    if (valor === null || respostaVazia(valor)) return null
    if (typeof valor !== 'string') throw new BriefingInvalido()
    return valor
  }
  const p = PERGUNTAS.get(id)
  if (!p) throw new BriefingInvalido()
  if (valor === null || respostaVazia(valor)) return null
  if (p.tipo === 'multi' || p.tipo === 'porFuncao') {
    if (typeof valor === 'string') throw new BriefingInvalido()
    if (p.tipo === 'multi' && valor.some((v) => !p.op.includes(v))) throw new BriefingInvalido()
    if (p.tipo === 'porFuncao' && valor.length > p.op.length) throw new BriefingInvalido()
    return valor
  }
  if (typeof valor !== 'string') throw new BriefingInvalido()
  if ((p.tipo === 'nivel' || p.tipo === 'escolha') && !p.op.includes(valor)) throw new BriefingInvalido()
  if (p.tipo === 'sn' && !SIM_NAO.some((x) => x === valor)) throw new BriefingInvalido()
  if (p.tipo === 'data' && !/^\d{4}-\d{2}-\d{2}$/.test(valor)) throw new BriefingInvalido()
  return valor
}

/**
 * **O briefing gravado do `Cliente Firmare` e o Mapa de Maturidade.**
 *
 * Toda leitura e escrita roda em `nasTabelasDaCarteiraComoUsuarioDeGestao`:
 * a RLS por grupo é a primeira camada, e "só a minha carteira" é conferida
 * aqui também, porque as rotas `briefings/:id` não trazem o cliente no
 * caminho para o guard conferir. "Não existe", "é de outro grupo" e "não é
 * da minha carteira" são a mesma resposta.
 *
 * A trilha (`auditoria_do_painel`) guarda só o FATO (criou, concluiu,
 * reabriu, acessou), nunca o conteúdo das respostas.
 */
@Injectable()
export class BriefingService {
  constructor(
    @Inject(BancoService) private readonly banco: BancoService,
    @Inject(RELOGIO) private readonly relogio: Relogio,
  ) {}

  listar(sessao: Sessao, clienteId: string): Promise<BriefingsDoClienteSaida> {
    return this.banco.nasTabelasDaCarteiraComoUsuarioDeGestao(sessao, async (c) => {
      await this.cliente(c, sessao, clienteId, false)
      const r = await c.query<Linha>(`SELECT ${COLUNAS} ${DE} WHERE b.cliente_carteira_id = $1 ORDER BY b.criado_em DESC, b.id`, [
        clienteId,
      ])
      await this.trilha(c, sessao, 'acessou', clienteId, null)
      return { briefings: r.rows.map(naLista) }
    })
  }

  /** "Iniciar briefing" (`abrirDiag`, L2206): cria o inicial, ou devolve o que já existe. */
  iniciar(sessao: Sessao, clienteId: string, dados: IniciarBriefingEntrada): Promise<BriefingSaida> {
    return this.banco.nasTabelasDaCarteiraComoUsuarioDeGestao(sessao, async (c) => {
      // O cliente travado enfileira dois "iniciar" concorrentes; o índice único parcial é a segunda rede.
      const cliente = await this.cliente(c, sessao, clienteId, true)
      const existente = await c.query<{ id: string }>(
        `SELECT id FROM briefings_carteira WHERE cliente_carteira_id = $1 AND tipo = 'inicial'`,
        [clienteId],
      )
      let id = existente.rows[0]?.id
      if (id === undefined) {
        const novo = await c.query<{ id: string }>(
          `INSERT INTO briefings_carteira (cliente_carteira_id, grupo_id, tipo, programa, dia, versao_do_roteiro, por_usuario_gestao_id)
           VALUES ($1, $2, 'inicial', $3, $4::date, $5, $6) RETURNING id`,
          [
            clienteId,
            cliente.grupo_id,
            dados.programa ?? programaPadrao(cliente.area_foco, cliente.produto),
            diaCivil(this.relogio.agora(), FUSO_DA_CARTEIRA),
            VERSAO_DO_ROTEIRO,
            sessao.id,
          ],
        )
        id = novo.rows[0]!.id
        await this.trilha(c, sessao, 'criou', id, { tipo: 'inicial' })
      }
      return { briefing: await this.completo(c, sessao, id) }
    })
  }

  ler(sessao: Sessao, briefingId: string): Promise<BriefingSaida> {
    return this.banco.nasTabelasDaCarteiraComoUsuarioDeGestao(sessao, async (c) => {
      const briefing = await this.completo(c, sessao, briefingId)
      await this.trilha(c, sessao, 'acessou', briefingId, null)
      return { briefing }
    })
  }

  /** Salvar durante a digitação: mescla só o que veio, sob a trava da linha. */
  salvar(sessao: Sessao, briefingId: string, dados: SalvarBriefingEntrada): Promise<BriefingSalvoSaida> {
    return this.banco.nasTabelasDaCarteiraComoUsuarioDeGestao(sessao, async (c) => {
      const l = await this.linha(c, sessao, briefingId, true)
      if (l.status === 'concluido') throw new BriefingConcluido()
      if (dados.programa !== undefined && l.tipo === 'reaplicacao' && dados.programa !== 'Gestão') throw new BriefingInvalido()

      const respostas = { ...l.respostas }
      for (const [id, valor] of Object.entries(dados.respostas ?? {})) {
        const aceita = respostaAceita(id, valor)
        if (aceita === null) delete respostas[id]
        else respostas[id] = aceita
      }
      const situacoes = { ...l.situacoes }
      const quem = { ...l.quem }
      for (const [id, s] of Object.entries(dados.situacoes ?? {})) {
        if (!ehIdDePergunta(id)) throw new BriefingInvalido()
        if (s === null) delete situacoes[id]
        else {
          situacoes[id] = s
          // Marcar "depois" pela primeira vez assume que a cliente responde (L2815).
          if (s === 'depois' && quem[id] === undefined) quem[id] = 'cliente'
        }
      }
      for (const [id, q] of Object.entries(dados.quem ?? {})) {
        if (!ehIdDePergunta(id)) throw new BriefingInvalido()
        quem[id] = q
      }
      const programa = dados.programa ?? programaDe(l.programa)

      await c.query(
        `UPDATE briefings_carteira
            SET programa = $2, respostas = $3::jsonb, situacoes = $4::jsonb, quem = $5::jsonb, atualizado_em = now()
          WHERE id = $1`,
        [briefingId, programa, JSON.stringify(respostas), JSON.stringify(situacoes), JSON.stringify(quem)],
      )
      return numerosDe({ tipo: l.tipo, programa, respostas, situacoes, quem })
    })
  }

  /** "Concluir briefing" / "Reabrir" (`concluirDiag`, L2937). Repetir não muda nada. */
  mudarStatus(sessao: Sessao, briefingId: string, concluir: boolean): Promise<BriefingSaida> {
    return this.banco.nasTabelasDaCarteiraComoUsuarioDeGestao(sessao, async (c) => {
      const l = await this.linha(c, sessao, briefingId, true)
      const novo = concluir ? 'concluido' : 'em_andamento'
      if (l.status !== novo) {
        await c.query(
          `UPDATE briefings_carteira
              SET status = $2, concluido_em = CASE WHEN $2 = 'concluido' THEN now() END, atualizado_em = now()
            WHERE id = $1`,
          [briefingId, novo],
        )
        await this.trilha(c, sessao, 'alterou', briefingId, { status: novo })
      }
      return { briefing: await this.completo(c, sessao, briefingId) }
    })
  }

  /** "Reaplicar o mapa" (`reaplicar`, L2899): só as perguntas dos cinco pilares, comparando com a base. */
  reaplicar(sessao: Sessao, baseId: string): Promise<BriefingSaida> {
    return this.banco.nasTabelasDaCarteiraComoUsuarioDeGestao(sessao, async (c) => {
      const base = await this.linha(c, sessao, baseId, true)
      if (base.tipo !== 'inicial' || base.programa !== 'Gestão') throw new ReaplicacaoSemBase()
      const novo = await c.query<{ id: string }>(
        `INSERT INTO briefings_carteira
           (cliente_carteira_id, grupo_id, tipo, base_id, programa, dia, versao_do_roteiro, por_usuario_gestao_id)
         VALUES ($1, $2, 'reaplicacao', $3, 'Gestão', $4::date, $5, $6) RETURNING id`,
        [
          base.cliente_carteira_id,
          base.grupo_id,
          base.id,
          diaCivil(this.relogio.agora(), FUSO_DA_CARTEIRA),
          VERSAO_DO_ROTEIRO,
          sessao.id,
        ],
      )
      const id = novo.rows[0]!.id
      await this.trilha(c, sessao, 'criou', id, { tipo: 'reaplicacao' })
      return { briefing: await this.completo(c, sessao, id) }
    })
  }

  /* ── leitura sob RLS, com "só a minha carteira" ──────────────────────── */

  private minhaCarteira(sessao: Sessao, responsavelDoCliente: string | null): void {
    const imposto = responsavelImpostoPeloPerfil(sessao)
    if (imposto !== null && imposto !== responsavelDoCliente) throw new BriefingNaoEncontrado()
  }

  private async cliente(
    c: pg.PoolClient,
    sessao: Sessao,
    clienteId: string,
    travar: boolean,
  ): Promise<{ grupo_id: string; produto: string; area_foco: string | null }> {
    const r = await c.query<{
      grupo_id: string
      produto: string
      area_foco: string | null
      responsavel_usuario_gestao_id: string | null
    }>(
      `SELECT grupo_id, produto, area_foco, responsavel_usuario_gestao_id
         FROM clientes_carteira WHERE id = $1 AND excluido_em IS NULL ${travar ? 'FOR UPDATE' : ''}`,
      [clienteId],
    )
    const cliente = r.rows[0]
    if (!cliente) throw new BriefingNaoEncontrado()
    this.minhaCarteira(sessao, cliente.responsavel_usuario_gestao_id)
    return cliente
  }

  private async linha(c: pg.PoolClient, sessao: Sessao, briefingId: string, travar: boolean): Promise<Linha> {
    const r = await c.query<Linha>(`SELECT ${COLUNAS} ${DE} WHERE b.id = $1 ${travar ? 'FOR UPDATE OF b' : ''}`, [briefingId])
    const l = r.rows[0]
    if (!l) throw new BriefingNaoEncontrado()
    this.minhaCarteira(sessao, l.responsavel_usuario_gestao_id)
    return l
  }

  private async completo(c: pg.PoolClient, sessao: Sessao, briefingId: string): Promise<BriefingCompleto> {
    const l = await this.linha(c, sessao, briefingId, false)
    let base: BriefingCompleto['base'] = null
    if (l.base_id !== null) {
      const b = await c.query<{ id: string; dia: string; respostas: Record<string, RespostaGravada> }>(
        `SELECT id, dia::text AS dia, respostas FROM briefings_carteira WHERE id = $1`,
        [l.base_id],
      )
      const linhaDaBase = b.rows[0]
      if (linhaDaBase) base = { id: linhaDaBase.id, dia: linhaDaBase.dia, respostas: linhaDaBase.respostas }
    }
    const reap = await c.query<{ id: string }>(
      `SELECT id FROM briefings_carteira WHERE base_id = $1 ORDER BY criado_em DESC, id LIMIT 1`,
      [l.id],
    )
    return {
      ...naLista(l),
      clienteId: l.cliente_carteira_id,
      nomeDoCliente: l.nome_do_cliente,
      versao: l.versao_do_roteiro,
      respostas: l.respostas,
      situacoes: l.situacoes,
      quem: l.quem,
      base,
      reaplicacaoMaisRecenteId: reap.rows[0]?.id ?? null,
    }
  }

  /** Só o fato, sem conteúdo: quem, quando, o quê. */
  private async trilha(
    c: pg.PoolClient,
    sessao: Sessao,
    acao: 'criou' | 'alterou' | 'acessou',
    entidadeId: string,
    para: Record<string, string> | null,
  ): Promise<void> {
    await c.query(
      `INSERT INTO auditoria_do_painel (ator_tipo, ator_id, acao, entidade, entidade_id, para)
       VALUES ('usuario_gestao', $1, $2, 'briefing_carteira', $3, $4::jsonb)`,
      [sessao.id, acao, entidadeId, para === null ? null : JSON.stringify(para)],
    )
  }
}
