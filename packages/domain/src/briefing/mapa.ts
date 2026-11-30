import {
  PILARES_DO_MAPA,
  PROGRAMAS,
  ROTEIRO,
  type BlocoDoRoteiro,
  type Pergunta,
  type PilarDoMapa,
  type Programa,
} from './roteiro'

/**
 * **O BRIEFING GRAVADO E O MAPA DE MATURIDADE — a conta, uma vez só.**
 *
 * Fonte: protótipo da Firmare Gestão, `index.html` L2193–2204 (blocos,
 * progresso, pendências) e L2257–2338 (`pilarScore`, `indiceGeral`, `faixa`,
 * `dadosMapa`, `textoRelatorio`, `textoResumoDiag`).
 *
 * Servidor e tela chamam estas funções; nenhum dos dois refaz a conta.
 *
 * **Arredondamento.** O protótipo usa `Math.round` sobre fração. Aqui é a
 * mesma regra (meio para cima) em inteiros: `⌊(2a + b) / 2b⌋`. As notas são
 * inteiros de 0 a 3 e os índices, inteiros de 0 a 100.
 */

export type RespostaDoBriefing = string | readonly string[]
export type RespostasDoBriefing = Readonly<Record<string, RespostaDoBriefing>>
export type SituacaoDaPergunta = 'depois' | 'na'
export type QuemRespondeDepois = 'cliente' | 'firmare'
export type TipoDeBriefing = 'inicial' | 'reaplicacao'

export type ConteudoDoBriefing = {
  readonly tipo: TipoDeBriefing
  readonly programa: Programa
  readonly respostas: RespostasDoBriefing
  readonly situacoes: Readonly<Record<string, SituacaoDaPergunta>>
  readonly quem: Readonly<Record<string, QuemRespondeDepois>>
}

/** O sufixo da anotação "O que foi dito" de uma pergunta de nível (L2219). */
export const SUFIXO_DA_NOTA = '__nota'

/** A pergunta que nunca sai da ferramenta: nem no resumo copiado, nem no relatório (L2334). */
export const PERGUNTA_DE_IMPRESSOES = 'impressoes'

export const ehPrograma = (v: unknown): v is Programa => PROGRAMAS.some((p) => p === v)

export function respostaVazia(v: RespostaDoBriefing | undefined | null): boolean {
  if (v === undefined || v === null) return true
  if (typeof v === 'string') return v.trim() === ''
  return v.every((x) => x.trim() === '')
}

/** A reaplicação do Mapa pergunta só os cinco pilares (`blocosDe`, L2193). */
export function blocosDoBriefing(tipo: TipoDeBriefing, programa: Programa): readonly BlocoDoRoteiro[] {
  if (tipo === 'reaplicacao') return ROTEIRO.filter((b) => b.pilar !== undefined)
  return ROTEIRO.filter((b) => !b.prog || b.prog.includes(programa))
}

const perguntasDe = (b: Pick<ConteudoDoBriefing, 'tipo' | 'programa'>): readonly Pergunta[] =>
  blocosDoBriefing(b.tipo, b.programa).flatMap((x) => x.perguntas)

const tratada = (b: ConteudoDoBriefing, p: Pergunta): boolean =>
  !respostaVazia(b.respostas[p.id]) || b.situacoes[p.id] === 'na'

/** `[tratadas, total]` (`progDiag`, L2203). */
export function progressoDoBriefing(b: ConteudoDoBriefing): { readonly tratadas: number; readonly total: number } {
  const ps = perguntasDe(b)
  return { tratadas: ps.filter((p) => tratada(b, p)).length, total: ps.length }
}

/** As marcadas para depois e ainda sem resposta (`pendentesDe`, L2204). */
export function pendentesDoBriefing(b: ConteudoDoBriefing): readonly Pergunta[] {
  return perguntasDe(b).filter((p) => b.situacoes[p.id] === 'depois' && respostaVazia(b.respostas[p.id]))
}

/** Todo id que uma resposta pode ter: as perguntas do roteiro e a anotação das de nível. */
const IDS_DE_RESPOSTA: ReadonlySet<string> = new Set(
  ROTEIRO.flatMap((b) => b.perguntas).flatMap((p) => (p.tipo === 'nivel' ? [p.id, p.id + SUFIXO_DA_NOTA] : [p.id])),
)
const IDS_DE_PERGUNTA: ReadonlySet<string> = new Set(ROTEIRO.flatMap((b) => b.perguntas).map((p) => p.id))

export const ehIdDeResposta = (id: string): boolean => IDS_DE_RESPOSTA.has(id)
export const ehIdDePergunta = (id: string): boolean => IDS_DE_PERGUNTA.has(id)

/* ───────── Mapa de Maturidade ───────── */

/** `Math.round(a / b)` para inteiros não negativos, sem passar por fração. */
const dividirArredondando = (a: number, b: number): number => Math.floor((2 * a + b) / (2 * b))

/** A nota de 0 a 3 de uma pergunta de nível respondida; `null` quando não há (`notaQ`, L2258). */
export function notaDaPergunta(p: Pergunta, respostas: RespostasDoBriefing): number | null {
  if (p.tipo !== 'nivel') return null
  const v = respostas[p.id]
  if (typeof v !== 'string' || respostaVazia(v)) return null
  const i = p.op.indexOf(v)
  return i >= 0 ? i : null
}

/** O índice de 0 a 100 de um conjunto de notas de 0 a 3; `null` sem nota (`pilarScore`, L2259). */
export function indiceDasNotas(notas: readonly number[]): number | null {
  if (notas.length === 0) return null
  const soma = notas.reduce((a, x) => a + x, 0)
  return dividirArredondando(soma * 100, notas.length * 3)
}

/** A média arredondada dos índices dos pilares que têm resposta (`indiceGeral`, L2260). */
export function indiceGeralDosPilares(indices: readonly (number | null)[]): number | null {
  const v = indices.filter((x): x is number => x !== null)
  if (v.length === 0) return null
  return dividirArredondando(
    v.reduce((a, x) => a + x, 0),
    v.length,
  )
}

export type FaixaDoMapa = 'critico' | 'atencao' | 'bom'

export const ROTULO_DA_FAIXA: Readonly<Record<FaixaDoMapa, string>> = {
  critico: 'Gestão reativa',
  atencao: 'Gestão em construção',
  bom: 'Gestão estruturada',
}

/** Abaixo de 40 é reativa; abaixo de 70, em construção; daí para cima, estruturada (`faixa`, L2261). */
export function faixaDoIndice(indice: number | null): FaixaDoMapa | null {
  if (indice === null) return null
  return indice < 40 ? 'critico' : indice < 70 ? 'atencao' : 'bom'
}

export type PilarNoMapa = {
  readonly id: PilarDoMapa
  readonly nome: string
  readonly curto: string
  readonly indice: number | null
  readonly faixa: FaixaDoMapa | null
  /** Um dos dois pilares mais fracos. */
  readonly prioridade: boolean
}

/** Uma resposta nos dois níveis mais baixos: o ponto de atuação imediata. */
export type LacunaDoMapa = {
  readonly perguntaId: string
  readonly pilar: PilarDoMapa
  readonly nomeDoPilar: string
  readonly nota: number
  readonly pergunta: string
  readonly hoje: string
  readonly oQueFoiDito: string | null
  readonly acao: string
}

export type MapaDeMaturidade = {
  readonly indice: number | null
  readonly faixa: FaixaDoMapa | null
  readonly pilares: readonly PilarNoMapa[]
  readonly maisForte: PilarNoMapa | null
  readonly maisFraco: PilarNoMapa | null
  readonly lacunas: readonly LacunaDoMapa[]
  /** As três ações do mês (`prior`, L2278): uma de cada pilar fraco, depois as piores notas. */
  readonly prioridades: readonly LacunaDoMapa[]
}

const BLOCOS_DOS_PILARES = ROTEIRO.filter((b): b is BlocoDoRoteiro & { pilar: PilarDoMapa } => b.pilar !== undefined)

/** `dadosMapa` (L2273–2281). */
export function mapaDeMaturidade(respostas: RespostasDoBriefing): MapaDeMaturidade {
  const indicePorPilar = new Map<PilarDoMapa, number | null>()
  for (const p of PILARES_DO_MAPA) {
    const notas = BLOCOS_DOS_PILARES.filter((b) => b.pilar === p.id)
      .flatMap((b) => b.perguntas)
      .map((q) => notaDaPergunta(q, respostas))
      .filter((n): n is number => n !== null)
    indicePorPilar.set(p.id, indiceDasNotas(notas))
  }

  const comIndice = PILARES_DO_MAPA.map((p) => ({ p, v: indicePorPilar.get(p.id) ?? null }))
    .filter((x): x is { p: (typeof PILARES_DO_MAPA)[number]; v: number } => x.v !== null)
    .sort((a, b) => a.v - b.v)
  const fracos = comIndice.slice(0, 2).map((x) => x.p.id)

  const pilares = PILARES_DO_MAPA.map((p): PilarNoMapa => {
    const indice = indicePorPilar.get(p.id) ?? null
    return { id: p.id, nome: p.nome, curto: p.curto, indice, faixa: faixaDoIndice(indice), prioridade: fracos.includes(p.id) }
  })
  const porId = (id: PilarDoMapa | undefined) => pilares.find((x) => x.id === id) ?? null

  const lacunas = BLOCOS_DOS_PILARES.flatMap((b) =>
    b.perguntas.flatMap((q): LacunaDoMapa[] => {
      const nota = notaDaPergunta(q, respostas)
      if (q.tipo !== 'nivel' || nota === null || nota > 1) return []
      const dito = respostas[q.id + SUFIXO_DA_NOTA]
      return [
        {
          perguntaId: q.id,
          pilar: b.pilar,
          nomeDoPilar: porId(b.pilar)?.nome ?? b.pilar,
          nota,
          pergunta: q.t,
          hoje: q.op[nota] ?? '',
          oQueFoiDito: typeof dito === 'string' && dito.trim() !== '' ? dito.trim() : null,
          acao: q.acao,
        },
      ]
    }),
  ).sort((a, b) => a.nota - b.nota || (indicePorPilar.get(a.pilar) ?? 0) - (indicePorPilar.get(b.pilar) ?? 0))

  const prioridades: LacunaDoMapa[] = []
  for (const k of fracos) {
    const g = lacunas.find((x) => x.pilar === k && !prioridades.includes(x))
    if (g) prioridades.push(g)
  }
  for (const g of lacunas) {
    if (prioridades.length < 3 && !prioridades.includes(g)) prioridades.push(g)
  }

  const indice = indiceGeralDosPilares(pilares.map((p) => p.indice))
  return {
    indice,
    faixa: faixaDoIndice(indice),
    pilares,
    maisForte: porId(comIndice.at(-1)?.p.id),
    maisFraco: porId(comIndice[0]?.p.id),
    lacunas,
    prioridades,
  }
}

/** A implantação em quatro semanas, igual para toda cliente (`PLANO_MES`, L2185–2190). */
export const PLANO_DO_MES: readonly {
  readonly semana: number
  readonly titulo: string
  readonly itens: readonly { readonly pilar: PilarDoMapa; readonly texto: string }[]
}[] = [
  {
    semana: 1,
    titulo: 'Rumo e diagnóstico',
    itens: [
      { pilar: 'rumo', texto: 'Briefing e Mapa de Maturidade apresentados' },
      { pilar: 'rumo', texto: 'Meta do mês definida e visível para a equipe' },
      { pilar: 'dados', texto: 'Três indicadores que guiam as decisões escolhidos' },
    ],
  },
  {
    semana: 2,
    titulo: 'Rituais e ferramenta',
    itens: [
      { pilar: 'processos', texto: 'FIR Clinic configurada com a equipe e os perfis' },
      { pilar: 'rituais', texto: 'Reunião semanal de resultados com dia, hora e pauta' },
      { pilar: 'rituais', texto: 'Alinhamento diário de 10 minutos' },
      { pilar: 'processos', texto: 'Rotinas recorrentes cadastradas na FIR Clinic' },
    ],
  },
  {
    semana: 3,
    titulo: 'Pessoas e processos',
    itens: [
      { pilar: 'pessoas', texto: 'Mapa de responsabilidades: quem faz o quê e o que decide' },
      { pilar: 'pessoas', texto: 'Equipe treinada na FIR Clinic' },
      { pilar: 'processos', texto: 'Follow up de orçamentos e pós consulta na ferramenta' },
      { pilar: 'rituais', texto: 'Primeira reunião de resultados conduzida com a equipe' },
    ],
  },
  {
    semana: 4,
    titulo: 'Resultado e continuidade',
    itens: [
      { pilar: 'dados', texto: 'Indicadores do mês consolidados' },
      { pilar: 'rituais', texto: 'Reunião de fechamento do mês' },
      { pilar: 'rumo', texto: 'Reaplicação do Mapa de Maturidade' },
      { pilar: 'rumo', texto: 'Plano dos 90 dias de uso da FIR Clinic' },
    ],
  },
]

/** As quatro falas que o relatório cita, "Na voz de quem lidera" (L2293). */
export const CITACOES_DO_MAPA: readonly { readonly perguntaId: string; readonly rotulo: string }[] = [
  { perguntaId: 'gestao_pra_voce', rotulo: 'O que é gestão para você' },
  { perguntaId: 'deixa_de_fazer', rotulo: 'O que deixa de fazer por causa da clínica' },
  { perguntaId: 'dono_refem', rotulo: 'Dono ou refém' },
  { perguntaId: 'dormir', rotulo: 'Para dormir tranquilo' },
]

const emTexto = (v: RespostaDoBriefing | undefined): string =>
  v === undefined ? '' : typeof v === 'string' ? v : v.join(', ')

/** `aaaa-mm-dd` → `dd/mm/aaaa`, sem passar por `Date` (data civil não tem fuso). */
const diaPorExtenso = (dia: string): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(dia) ? `${dia.slice(8, 10)}/${dia.slice(5, 7)}/${dia.slice(0, 4)}` : dia

function textoDaResposta(p: Pergunta, v: RespostaDoBriefing | undefined): string {
  if (v === undefined) return ''
  if (p.tipo === 'data' && typeof v === 'string') return diaPorExtenso(v)
  if (p.tipo === 'porFuncao' && typeof v !== 'string') {
    return p.op
      .map((f, i) => [f, v[i]?.trim() ?? ''] as const)
      .filter(([, n]) => n !== '')
      .map(([f, n]) => `${f} ${n}`)
      .join(', ')
  }
  return emTexto(v)
}

/**
 * O texto do relatório do Mapa, para copiar (`textoRelatorio`, L2319–2327).
 * `respostasDaVoz` são as do mapa inicial quando este é uma reaplicação: as
 * notas de 0 a 10 foram perguntadas lá.
 */
export function textoDoRelatorioDoMapa(
  nomeDoCliente: string,
  respostas: RespostasDoBriefing,
  respostasDaVoz: RespostasDoBriefing = respostas,
): string {
  const m = mapaDeMaturidade(respostas)
  const faixa = m.faixa ? ROTULO_DA_FAIXA[m.faixa] : ''
  const linhas = [
    `MAPA DE MATURIDADE DE GESTÃO · ${nomeDoCliente}`,
    `Índice geral: ${m.indice ?? '—'}/100${faixa ? ` (${faixa})` : ''}`,
    '',
    'PILARES',
    ...m.pilares.map((p) => `• ${p.nome}: ${p.indice ?? '—'}`),
  ]
  if (!respostaVazia(respostasDaVoz.controle_0_10)) {
    const sem = respostaVazia(respostasDaVoz.sem_voce_0_10) ? '—' : emTexto(respostasDaVoz.sem_voce_0_10)
    linhas.push(
      '',
      `No controle da clínica: ${emTexto(respostasDaVoz.controle_0_10)}/10 · A clínica funciona sem quem lidera: ${sem}/10`,
    )
  }
  linhas.push('', 'PRIORIDADES DO MÊS', ...m.prioridades.map((g, i) => `${i + 1}. ${g.acao}`))
  linhas.push(
    '',
    'PONTOS DE ATUAÇÃO IMEDIATA',
    ...m.lacunas.map((g) => `• ${g.nomeDoPilar}: ${g.pergunta} Hoje: ${g.hoje}. Ação: ${g.acao}`),
  )
  linhas.push(
    '',
    'IMPLANTAÇÃO EM 4 SEMANAS',
    ...PLANO_DO_MES.map((w) => `Semana ${w.semana} · ${w.titulo}: ${w.itens.map((x) => x.texto).join('; ')}`),
  )
  return linhas.join('\n') + '\n'
}

/**
 * O resumo do briefing, para copiar (`textoResumoDiag`, L2329–2338).
 * "Impressões de quem conduziu" nunca entra: é uso interno (L2334).
 */
export function textoDoResumoDoBriefing(
  b: ConteudoDoBriefing & { readonly nomeDoCliente: string; readonly dia: string; readonly versao: string },
): string {
  const linhas = [
    `BRIEFING · ${b.nomeDoCliente}`,
    `Programa: ${b.programa} · ${diaPorExtenso(b.dia)} · Roteiro Firmare versão ${b.versao}`,
  ]
  blocosDoBriefing(b.tipo, b.programa).forEach((bloco, i) => {
    const ps = bloco.perguntas.filter((p) => !respostaVazia(b.respostas[p.id]) && p.id !== PERGUNTA_DE_IMPRESSOES)
    if (ps.length === 0) return
    linhas.push('', `${i + 1}. ${bloco.titulo.toUpperCase()}`)
    for (const p of ps) linhas.push(`• ${p.t}: ${textoDaResposta(p, b.respostas[p.id])}`)
  })
  const pend = pendentesDoBriefing(b)
  if (pend.length > 0) {
    linhas.push('', 'PERGUNTAR DEPOIS')
    for (const p of pend) linhas.push(`• ${p.t} (${b.quem[p.id] === 'firmare' ? 'Firmare' : 'cliente'})`)
  }
  const falta = perguntasDe(b).filter((p) => !tratada(b, p) && b.situacoes[p.id] !== 'depois')
  if (falta.length > 0) linhas.push('', `Não tratadas (${falta.length}): ${falta.map((p) => p.t).join('; ')}`)
  return linhas.join('\n') + '\n'
}

/** A lista do que ficou para a cliente responder, para mandar a ela: só as perguntas, nunca outra resposta. */
export function textoDasPendenciasDaCliente(b: ConteudoDoBriefing): string {
  const ps = pendentesDoBriefing(b).filter((p) => (b.quem[p.id] ?? 'cliente') === 'cliente')
  if (ps.length === 0) return ''
  return ['Ficaram estas perguntas do nosso briefing para você me responder:', '', ...ps.map((p, i) => `${i + 1}. ${p.t}`)].join(
    '\n',
  )
}
