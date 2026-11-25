import { z } from 'zod'
import { DiaCivil, Hora, Uuid } from './comum'
import { MotivoDeSuporte } from './tarefas'

/**
 * A agenda do sistema da clínica (ADR 0019) — `GET/PUT /v1/agenda-externa`.
 *
 * O link iCal é SEGREDO: entra pelo `PUT` e nunca sai. A tela recebe só
 * `urlMascarada` (host + 4 últimos caracteres), o bastante para a gestora
 * reconhecer qual link está colado sem que a recepção, o log do navegador ou
 * uma captura de tela levem o token.
 */
export const ResumoDaSincronizacao = z.object({
  vistos: z.number().int(),
  criados: z.number().int(),
  reagendados: z.number().int(),
  desmarcados: z.number().int(),
  ignorados: z.number().int(),
  pacientesNovos: z.number().int(),
  /** Consultas que não viraram cartão porque o paciente foi desativado (B.7). Resumos antigos não têm. */
  pacienteDesativado: z.number().int().optional(),
  /*
   * Spec medx-o-que-e-desta-clinica R5 e R8. Resumos antigos não têm nenhum
   * destes; a tela trata ausente como zero. Só contagens: nem id, nem nome.
   */
  /** Consultas ignoradas porque o telefone é de quem pediu para não ser cadastrado de novo (R8). */
  suprimidos: z.number().int().optional(),
  /**
   * Consultas que não viraram cartão e foram para a recepção como "Conferir
   * esta consulta" (R8: só o nome bateu com uma supressão). A tarefa não diz o porquê.
   */
  paraConferir: z.number().int().optional(),
  /** Agendamentos que já são de outra clínica da mesma conta do MedX: nenhum cartão aqui (R5, posse). */
  deOutraClinica: z.number().int().optional(),
  /** Cartões que saíram do fluxo nesta rodada porque o agendamento foi para outra clínica do MedX (NG-7 a). */
  foramParaOutraClinica: z.number().int().optional(),
  /**
   * A PROPOSTA à recepção (NG-7 b): consultas futuras cujo cartão continua
   * aberto e que saíram do filtro da agenda quando a clínica trocou de setor —
   * "N consultas saíram do filtro da agenda". Não é desta rodada: é o que
   * ainda espera decisão.
   */
  foraDoFiltro: z.number().int().optional(),
})
export type ResumoDaSincronizacao = z.infer<typeof ResumoDaSincronizacao>

/**
 * Um ciclo de leitura da agenda do MedX (spec integracao-medx B.12, D.1): o
 * que a integração leu, em contagens. Sem id e sem nome de ninguém.
 */
export const CicloDaAgenda = z.object({
  /** ISO 8601 UTC. */
  em: z.string(),
  janelaDe: z.string(),
  janelaAte: z.string(),
  agendamentosLidos: z.number().int(),
  paginas: z.number().int(),
  chamadasDeContato: z.number().int(),
  confirmacoesPorId: z.number().int(),
  resultado: z.enum(['ok', 'falhou']),
})
export type CicloDaAgenda = z.infer<typeof CicloDaAgenda>

export const AgendaExterna = z.discriminatedUnion('configurada', [
  z.object({ configurada: z.literal(false) }),
  z.object({
    configurada: z.literal(true),
    /** De onde vem a agenda (spec integracao-medx B.9). Com `medx`, a tela é só leitura (D.1). */
    provedor: z.enum(['ical', 'medx']),
    ativa: z.boolean(),
    /** Vazio no MedX: ele não tem link. */
    urlMascarada: z.string(),
    responsavelId: Uuid,
    responsavelNome: z.string(),
    palavrasIgnorar: z.array(z.string()),
    /** ISO 8601 UTC. */
    ultimaLeituraEm: z.string().nullable(),
    ultimoSucessoEm: z.string().nullable(),
    /** Mensagem para a tela. Vazio quando a última leitura deu certo. */
    ultimoErro: z.string(),
    ultimoResumo: ResumoDaSincronizacao.nullable(),
    /** Os últimos ciclos do MedX, o mais recente primeiro. Vazio no iCal. */
    ciclos: z.array(CicloDaAgenda),
  }),
])
export type AgendaExterna = z.infer<typeof AgendaExterna>

/**
 * Salvar a agenda. `url` é obrigatória na primeira vez e opcional depois:
 * ausente, o link guardado continua — a tela não tem o link para reenviar, e
 * é assim que deve ser.
 */
export const SalvarAgendaExterna = z
  .object({
    url: z
      .string()
      .trim()
      .max(2000)
      .regex(/^(https|webcals?):\/\//i, 'Cole o link iCal completo, começando com https:// ou webcal://.')
      .optional(),
    responsavelId: Uuid,
    ativa: z.boolean(),
    palavrasIgnorar: z.array(z.string().trim().min(1).max(40)).max(40).optional(),
  })
  .strict()
export type SalvarAgendaExterna = z.infer<typeof SalvarAgendaExterna>

/** `POST /v1/agenda-externa/sincronizar` — o pedido entra na fila do worker. */
export const SincronizacaoPedida = z.object({ pedida: z.literal(true) })
export type SincronizacaoPedida = z.infer<typeof SincronizacaoPedida>

/*
 * A REVISÃO DA AGENDA DO MEDX NO BALCÃO (spec `medx-o-que-e-desta-clinica`
 * R5, LG-7 e NG-7 b; ticket T6a). Duas listas e duas decisões, sob
 * `/v1/agenda-externa` e a mesma permissão (`config`).
 *
 * O que NUNCA atravessa: nome ou id do setor, id do MedX, impressão, a escolha
 * (`escolha_id`), o motivo do Operador e qualquer coisa de outra clínica. Nenhum
 * campo é monetário: a redação de valores não tem o que apagar aqui.
 */

/**
 * Um cartão da agenda, como a revisão o mostra: o bastante para a recepção
 * reconhecê-lo e abri-lo (`tarefaId`). `pacienteNome` é `null` na tarefa
 * "Conferir esta consulta", que não tem paciente.
 */
export const CartaoDaRevisaoDaAgenda = z
  .object({
    tarefaId: Uuid,
    descricao: z.string(),
    pacienteNome: z.string().nullable(),
    /** O dia e a hora do cartão, no fuso da clínica. */
    dia: DiaCivil,
    hora: Hora.nullable(),
  })
  .strict()
export type CartaoDaRevisaoDaAgenda = z.infer<typeof CartaoDaRevisaoDaAgenda>

/**
 * `GET /v1/agenda-externa/cartoes-em-revisao` (LG-7): os cartões abertos que
 * vieram de uma escolha do MedX que o Operador marcou como errada, à espera da
 * decisão da clínica. O mais antigo primeiro.
 */
export const CartoesEmRevisaoDaAgenda = z
  .object({
    cartoes: z.array(
      CartaoDaRevisaoDaAgenda.extend({
        /** ISO 8601 UTC: quando o cartão entrou na revisão. */
        entrouEm: z.string(),
      }).strict(),
    ),
  })
  .strict()
export type CartoesEmRevisaoDaAgenda = z.infer<typeof CartoesEmRevisaoDaAgenda>

/**
 * `PUT /v1/agenda-externa/cartoes-em-revisao/:tarefaId`. `excluir` passa pelo
 * caminho de sempre da exclusão de tarefa (soft delete, trilha, estorno), na
 * mesma transação; `manter` não toca o cartão. A decisão é uma vez só.
 * `motivo` é o do Suporte Firmare (obrigatório na sessão de suporte, opcional
 * para a pessoa da clínica), como em `DELETE /v1/tarefas/:id`.
 */
export const DecidirCartaoEmRevisao = z
  .object({ decisao: z.enum(['excluir', 'manter']), motivo: MotivoDeSuporte.optional() })
  .strict()
export type DecidirCartaoEmRevisao = z.infer<typeof DecidirCartaoEmRevisao>

export const CartaoEmRevisaoDecidido = z
  .object({
    tarefaId: Uuid,
    decisao: z.enum(['excluir', 'manter']),
    /** ISO 8601 UTC. */
    decididaEm: z.string(),
  })
  .strict()
export type CartaoEmRevisaoDecidido = z.infer<typeof CartaoEmRevisaoDecidido>

/**
 * `GET /v1/agenda-externa/fora-do-filtro` (NG-7 b, D-L6): a proposta "N
 * consultas saíram do filtro da agenda", item a item. Consultas FUTURAS que
 * saíram do filtro quando a clínica trocou de setor, cujo cartão continua
 * aberto em agendado ou confirmado e que ninguém decidiu ainda. É a mesma
 * condição da contagem `foraDoFiltro` do resumo. A mais próxima primeiro.
 */
export const ForaDoFiltroDaAgenda = z
  .object({
    consultas: z.array(
      CartaoDaRevisaoDaAgenda.extend({
        /** ISO 8601 UTC: o início da consulta, como a agenda o disse por último. */
        inicio: z.string(),
      }).strict(),
    ),
  })
  .strict()
export type ForaDoFiltroDaAgenda = z.infer<typeof ForaDoFiltroDaAgenda>

/**
 * `PUT /v1/agenda-externa/fora-do-filtro/:tarefaId`. `manter` é "manter sem
 * agenda": o cartão fica como está e deixa de seguir a agenda do MedX.
 * `excluir` exclui o cartão pelo caminho de sempre. As duas liberam a posse do
 * agendamento na hora, e a clínica que passou a ler o setor cria o cartão dela
 * na próxima leitura.
 */
export const DecidirForaDoFiltro = z
  .object({ decisao: z.enum(['excluir', 'manter']), motivo: MotivoDeSuporte.optional() })
  .strict()
export type DecidirForaDoFiltro = z.infer<typeof DecidirForaDoFiltro>

export const ForaDoFiltroDecidido = z
  .object({ tarefaId: Uuid, decisao: z.enum(['excluir', 'manter']) })
  .strict()
export type ForaDoFiltroDecidido = z.infer<typeof ForaDoFiltroDecidido>
