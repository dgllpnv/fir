import { PROGRAMAS } from '@fir/domain'
import { z } from 'zod'
import { DiaCivil, Uuid } from './comum'

/**
 * **O briefing gravado e o Mapa de Maturidade** (protótipo da Firmare Gestão,
 * `vDiag` L2231–2256, `vRelatorio` L2286–2318, `cDiagnostico` L2410–2416).
 *
 * As respostas viajam como `id da pergunta → texto` (ou lista de textos, nas
 * perguntas de múltipla escolha e de "quantas por função"). O servidor recusa
 * id que não é do roteiro. Progresso, pendências e o índice do Mapa vêm
 * calculados do servidor (`packages/domain/src/briefing/mapa.ts`).
 *
 * Nenhum campo monetário tipado: "R$" no roteiro é texto que a consultora
 * anota, não entra em conta nenhuma.
 */

export const ProgramaDoBriefing = z.enum(PROGRAMAS)
export type ProgramaDoBriefing = z.infer<typeof ProgramaDoBriefing>

export const TipoDeBriefing = z.enum(['inicial', 'reaplicacao'])
export const StatusDoBriefing = z.enum(['em_andamento', 'concluido'])
export type StatusDoBriefing = z.infer<typeof StatusDoBriefing>

/** Limites de tamanho: texto livre é onde o dado escapa do controle. */
export const LIMITE_DA_RESPOSTA = 4000
const textoDaResposta = z.string().max(LIMITE_DA_RESPOSTA, `até ${LIMITE_DA_RESPOSTA} caracteres`)
const itemDaLista = z.string().max(200, 'até 200 caracteres')

export const RespostaDoBriefing = z.union([textoDaResposta, z.array(itemDaLista).max(20, 'até 20 itens')])
export type RespostaDoBriefing = z.infer<typeof RespostaDoBriefing>

const idDePergunta = z.string().min(1).max(60)

const ProgressoDoBriefing = z.object({ tratadas: z.number().int(), total: z.number().int() })

export const BriefingNaLista = z.object({
  id: Uuid,
  titulo: z.string(),
  tipo: TipoDeBriefing,
  /** O briefing que esta reaplicação compara; `null` no inicial. */
  baseId: Uuid.nullable(),
  programa: ProgramaDoBriefing,
  dia: DiaCivil,
  status: StatusDoBriefing,
  conduzidoPor: z.string().nullable(),
  progresso: ProgressoDoBriefing,
  pendentes: z.number().int(),
  /** Só no programa Gestão e com ao menos um pilar respondido. */
  indiceDoMapa: z.number().int().nullable(),
})
export type BriefingNaLista = z.infer<typeof BriefingNaLista>

export const BriefingsDoClienteSaida = z.object({ briefings: z.array(BriefingNaLista) })
export type BriefingsDoClienteSaida = z.infer<typeof BriefingsDoClienteSaida>

export const BriefingCompleto = BriefingNaLista.extend({
  clienteId: Uuid,
  nomeDoCliente: z.string(),
  versao: z.string(),
  respostas: z.record(idDePergunta, RespostaDoBriefing),
  situacoes: z.record(idDePergunta, z.enum(['depois', 'na'])),
  quem: z.record(idDePergunta, z.enum(['cliente', 'firmare'])),
  /** Na reaplicação: o mapa inicial, para comparar. */
  base: z
    .object({ id: Uuid, dia: DiaCivil, respostas: z.record(idDePergunta, RespostaDoBriefing) })
    .nullable(),
  /** No inicial: a reaplicação mais recente, se houver. */
  reaplicacaoMaisRecenteId: Uuid.nullable(),
})
export type BriefingCompleto = z.infer<typeof BriefingCompleto>

export const BriefingSaida = z.object({ briefing: BriefingCompleto })
export type BriefingSaida = z.infer<typeof BriefingSaida>

export const IniciarBriefingEntrada = z.object({ programa: ProgramaDoBriefing.optional() })
export type IniciarBriefingEntrada = z.infer<typeof IniciarBriefingEntrada>

/**
 * Salvar durante a digitação: só o que mudou. `null` apaga a resposta ou
 * desmarca a situação.
 */
export const SalvarBriefingEntrada = z
  .object({
    programa: ProgramaDoBriefing.optional(),
    respostas: z.record(idDePergunta, RespostaDoBriefing.nullable()).optional(),
    situacoes: z.record(idDePergunta, z.enum(['depois', 'na']).nullable()).optional(),
    quem: z.record(idDePergunta, z.enum(['cliente', 'firmare'])).optional(),
  })
  .refine(
    (d) =>
      Object.keys(d.respostas ?? {}).length + Object.keys(d.situacoes ?? {}).length + Object.keys(d.quem ?? {}).length <= 200,
    'até 200 perguntas por vez',
  )
export type SalvarBriefingEntrada = z.infer<typeof SalvarBriefingEntrada>

export const BriefingSalvoSaida = z.object({
  progresso: ProgressoDoBriefing,
  pendentes: z.number().int(),
  indiceDoMapa: z.number().int().nullable(),
})
export type BriefingSalvoSaida = z.infer<typeof BriefingSalvoSaida>
