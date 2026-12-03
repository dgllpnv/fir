import { z } from 'zod'
import { CicloDaAgenda, ResumoDaSincronizacao } from './agenda'
import { DiaCivil } from './comum'

/**
 * AS INTEGRAÇÕES DA CLÍNICA no painel do superadmin (spec `integracao-medx.md`, seção A).
 *
 * A chave entra por aqui e **nunca sai**: a resposta tem só os 4 últimos
 * caracteres (gate S-9). Nenhum campo monetário — o painel não mostra dinheiro.
 */

/**
 * A chave colada. Sem espaço nem quebra de linha (colar com espaço é o erro
 * mais comum, e um token com espaço nunca autentica). Os limites são folgados:
 * o formato do token do MedX não é documentado.
 */
export const ChaveDeIntegracaoEntrada = z
  .object({
    chave: z
      .string()
      .trim()
      .min(16, 'A chave parece incompleta. Copie de novo, inteira.')
      .max(2000, 'A chave é longa demais. Confira o que foi colado.')
      .regex(/^[\x21-\x7e]+$/, 'A chave não pode ter espaço, quebra de linha nem acento.'),
  })
  .strict()
export type ChaveDeIntegracaoEntrada = z.infer<typeof ChaveDeIntegracaoEntrada>

/** O termo da clínica autorizando a leitura (LGPD B1). Sem ele, nada liga. */
export const TermoDeIntegracaoEntrada = z
  .object({
    assinadoEm: DiaCivil,
    assinadoPor: z.string().trim().min(1, 'Diga quem assinou pela clínica.').max(200),
    versao: z.string().trim().min(1, 'Diga a versão do termo.').max(50),
  })
  .strict()
export type TermoDeIntegracaoEntrada = z.infer<typeof TermoDeIntegracaoEntrada>

export const LigacoesDaIntegracaoEntrada = z
  .object({
    agenda: z.boolean(),
    faturamento: z.boolean(),
    /**
     * O PADRÃO da régua das metas dos meses novos (spec C.10). A régua de cada
     * mês é gravada com a meta: trocar aqui não muda mês que já tem meta.
     */
    metaMedidaPor: z.enum(['fir', 'medx']).default('fir'),
  })
  .strict()
  .refine((x) => x.metaMedidaPor === 'fir' || x.faturamento, {
    message: 'A meta só pode ser medida pelo MedX com o faturamento do MedX ligado.',
    path: ['metaMedidaPor'],
  })
export type LigacoesDaIntegracaoEntrada = z.infer<typeof LigacoesDaIntegracaoEntrada>

/**
 * Os códigos de status do MedX que significam "cancelado" (spec B.8), de
 * `GET /agenda/catalogos` (0–12). Configurados por clínica: nenhum código no
 * código-fonte. Vazio = só o sumiço confirmado por id desmarca.
 */
export const StatusDeCanceladoEntrada = z
  .object({ codigos: z.array(z.number().int().min(0).max(12)).max(13) })
  .strict()
export type StatusDeCanceladoEntrada = z.infer<typeof StatusDeCanceladoEntrada>

/** Um status do catálogo do MedX (`GET /agenda/catalogos`), gravado no último teste verde. */
export const StatusDoMedx = z.object({ id: z.number().int(), nome: z.string() }).strict()
export type StatusDoMedx = z.infer<typeof StatusDoMedx>

/**
 * O estado técnico da agenda do MedX, para o superadmin (spec D.2). `null`
 * enquanto a clínica não tiver a agenda ligada ao MedX alguma vez.
 */
export const AgendaDoMedxNoPainel = z
  .object({
    ativa: z.boolean(),
    ultimaLeituraEm: z.string().nullable(),
    ultimoSucessoEm: z.string().nullable(),
    ultimoErro: z.string(),
    ultimoResumo: ResumoDaSincronizacao.nullable(),
    ciclos: z.array(CicloDaAgenda),
  })
  .strict()
export type AgendaDoMedxNoPainel = z.infer<typeof AgendaDoMedxNoPainel>

export const EstadoDaVerificacao = z.enum(['sem_chave', 'nao_verificada', 'pedida', 'ok', 'recusada'])
export type EstadoDaVerificacao = z.infer<typeof EstadoDaVerificacao>

/**
 * Um id do MedX (unidade ou setor): inteiro COM sinal (negativo é válido,
 * spec `medx-o-que-e-desta-clinica` R4), em texto — `bigint` no banco, e o
 * JSON não guarda inteiro de 64 bits sem perder dígito.
 */
export const IdDoMedx = z
  .string()
  .regex(/^-?[0-9]{1,18}$/, 'Escolha da lista do último teste de conexão.')
  // A forma canônica ("007" e "-0" são 7 e 0): é ela que o servidor compara
  // com a escolha gravada para saber se é uma TROCA (R7).
  .transform((s) => BigInt(s).toString())
export type IdDoMedx = z.infer<typeof IdDoMedx>

/**
 * A confirmação do titular da conta do MedX para TROCAR a unidade ou o setor
 * (R7, LG): quem confirmou e em que dia. Vai para a trilha; sem ela, a troca
 * não é gravada. A primeira escolha não precisa dela.
 */
export const ConfirmacaoDoTitularEntrada = z
  .object({
    confirmadaPor: z.string().trim().min(1, 'Diga quem confirmou pelo titular.').max(200),
    confirmadaEm: DiaCivil,
  })
  .strict()
export type ConfirmacaoDoTitularEntrada = z.infer<typeof ConfirmacaoDoTitularEntrada>

/**
 * "Qual clínica do MedX é esta?" e o setor da agenda (R4, R5). Só ids do
 * instantâneo do último teste verde da chave atual: o servidor copia de lá o
 * nome, a cidade e a impressão, e recusa (422) o que não estiver lá.
 */
export const EscolhaDoMedxEntrada = z
  .object({
    unidadeId: IdDoMedx.nullable(),
    setorId: IdDoMedx.nullable(),
    confirmacaoDoTitular: ConfirmacaoDoTitularEntrada.optional(),
  })
  .strict()
  .refine((x) => x.unidadeId !== null || x.setorId !== null, {
    message: 'Escolha a clínica do MedX, o setor da agenda, ou os dois.',
    path: ['unidadeId'],
  })
export type EscolhaDoMedxEntrada = z.infer<typeof EscolhaDoMedxEntrada>

/**
 * A autorização do titular da conta do MedX (R7): só o nome (nunca o
 * documento), quem assinou por ele, o dia e a versão do termo. A CONTA
 * autorizada não vem do cliente: o servidor grava a conta atual da integração.
 */
export const AutorizacaoDoTitularEntrada = z
  .object({
    titularNome: z.string().trim().min(1, 'Diga o nome do titular da conta do MedX.').max(200),
    assinadaPor: z.string().trim().min(1, 'Diga quem assinou pelo titular.').max(200),
    assinadaEm: DiaCivil,
    versao: z.string().trim().min(1, 'Diga a versão do termo.').max(50),
  })
  .strict()
export type AutorizacaoDoTitularEntrada = z.infer<typeof AutorizacaoDoTitularEntrada>

/** "Marcar escolha como errada" (LG-7): por quê, para a trilha. */
export const EscolhaErradaEntrada = z
  .object({ motivo: z.string().trim().min(1, 'Diga por que a escolha estava errada.').max(300) })
  .strict()
export type EscolhaErradaEntrada = z.infer<typeof EscolhaErradaEntrada>

/** A escolha ATIVA, como o Operador a vê. Nunca a impressão da unidade. */
export const EscolhaDoMedxNoPainel = z
  .object({
    escolhaId: z.string(),
    escolhidaEm: z.string(),
    unidade: z.object({ id: IdDoMedx, nome: z.string(), cidade: z.string().nullable() }).strict().nullable(),
    setor: z.object({ id: IdDoMedx, nome: z.string() }).strict().nullable(),
  })
  .strict()
export type EscolhaDoMedxNoPainel = z.infer<typeof EscolhaDoMedxNoPainel>

/** A autorização gravada. `daContaAtual`: ela vale para a conta de agora (R7, SG-11). */
export const AutorizacaoDoTitularNoPainel = z
  .object({
    titularNome: z.string(),
    assinadaPor: z.string(),
    assinadaEm: DiaCivil,
    versao: z.string(),
    daContaAtual: z.boolean(),
  })
  .strict()
export type AutorizacaoDoTitularNoPainel = z.infer<typeof AutorizacaoDoTitularNoPainel>

/** Exatamente isto, e nada além (S-9). Nada de JWT, `expiresIn` nem a chave. */
export const IntegracaoNoPainel = z
  .object({
    provedor: z.enum(['so_fir', 'medx']),
    estado: EstadoDaVerificacao,
    finalDaChave: z.string().nullable(),
    verificadaEm: z.string().nullable(),
    usuarioExterno: z.string().nullable(),
    contaExterna: z.string().nullable(),
    escopos: z.array(z.string()),
    unidades: z.number().int(),
    ligadoAgenda: z.boolean(),
    ligadoFaturamento: z.boolean(),
    /** Padrão da régua das metas dos meses novos. */
    metaMedidaPor: z.enum(['fir', 'medx']),
    statusDeCancelado: z.array(z.number().int()),
    catalogoDeStatus: z.array(StatusDoMedx),
    agenda: AgendaDoMedxNoPainel.nullable(),
    termo: z
      .object({ assinadoEm: DiaCivil, assinadoPor: z.string(), versao: z.string() })
      .nullable(),
    ultimoErro: z.string(),
    /** A unidade e o setor escolhidos (R4, R5). */
    escolha: EscolhaDoMedxNoPainel.nullable(),
    autorizacaoDoTitular: AutorizacaoDoTitularNoPainel.nullable(),
    /**
     * "Esta conta do MedX já é usada em Clínica X, do mesmo grupo." (R2), só
     * quando a conta é admissível e está em outras clínicas. Só o Operador vê.
     */
    contaNoGrupo: z.string().nullable(),
    /**
     * A integração já tem conta do MedX resolvida (o último teste verde a
     * conheceu, e colar a chave de novo ainda não a esqueceu). É o sinal de
     * que "Trocar a chave da conta" existe (R1).
     */
    temConta: z.boolean(),
    /**
     * Os nomes das OUTRAS clínicas da mesma conta, em ordem alfabética, para o
     * aviso de revogação (R7, LG R-3): "Esta chave também é usada em X e Y.
     * Revogar no MedX desliga as três. Remover aqui desliga só esta." A mesma
     * regra de `contaNoGrupo`: só quando a conta é admissível no grupo; fora
     * disso, vazio — nunca um nome de fora do grupo (SG-4).
     */
    clinicasDaConta: z.array(z.string()),
  })
  .strict()
export type IntegracaoNoPainel = z.infer<typeof IntegracaoNoPainel>

/**
 * O instantâneo do último teste verde da chave atual (R9), para a tela "Qual
 * clínica do MedX é esta?". Vazio sem teste verde, ou passadas 24 h.
 * `razaoSocial` só quando o nome não distingue duas unidades (LG R-4);
 * `tomadaPor`: o nome da outra clínica do MESMO grupo que já a escolheu;
 * `indisponivel`: tomada fora disso, sem nome (SG-4).
 */
export const CatalogoDoMedxNoPainel = z
  .object({
    testadoEm: z.string().nullable(),
    unidades: z.array(
      z
        .object({
          id: IdDoMedx,
          nome: z.string(),
          cidade: z.string().nullable(),
          razaoSocial: z.string().nullable(),
          tomadaPor: z.string().nullable(),
          indisponivel: z.boolean(),
        })
        .strict(),
    ),
    /**
     * `consultasProximas`: quantas consultas o setor tem nos 14 dias depois do
     * teste, até 200 (200 = "200 ou mais"); `null` quando não foi contado.
     */
    setores: z.array(
      z.object({ id: IdDoMedx, nome: z.string(), consultasProximas: z.number().int().min(0).max(200).nullable() }).strict(),
    ),
  })
  .strict()
export type CatalogoDoMedxNoPainel = z.infer<typeof CatalogoDoMedxNoPainel>

/**
 * A escolha gravada. `avisoDasMetas`: na troca da unidade, as metas medidas
 * pelo MedX são recalculadas em todos os meses (NG-4). `escolhaAnterior`: na
 * troca, quantos cartões abertos vieram da escolha que saiu (LG-7), para o
 * Operador decidir se a marca como errada.
 */
export const EscolhaDoMedxGravada = z
  .object({
    integracao: IntegracaoNoPainel,
    avisoDasMetas: z.string().nullable(),
    escolhaAnterior: z.object({ escolhaId: z.string(), cartoesAbertos: z.number().int() }).strict().nullable(),
  })
  .strict()
export type EscolhaDoMedxGravada = z.infer<typeof EscolhaDoMedxGravada>

/** "Marcar escolha como errada" (LG-7): quantos cartões dela estão na revisão da clínica. */
export const EscolhaMarcadaComoErrada = z
  .object({ escolhaId: z.string(), cartoesEmRevisao: z.number().int() })
  .strict()
export type EscolhaMarcadaComoErrada = z.infer<typeof EscolhaMarcadaComoErrada>

/**
 * Uma escolha ANTERIOR desta clínica (LG-7), para "Marcar escolha como
 * errada" depois de sair da tela da troca. Só as inativas que a retenção
 * ainda não apagou (90 dias) e as já marcadas; nunca a ativa, nunca a
 * impressão. Os nomes vêm da trilha das escolhas.
 *
 * - `unidadeNome`/`setorNome`: `null` quando a escolha não tinha aquele lado;
 * - `ativaDe`/`ativaAte`: instantes UTC (ISO). `null` só se a trilha não os
 *   tiver (escolha de antes da trilha das escolhas);
 * - `cartoesAbertos`: quantos cartões abertos vieram dela, agora;
 * - `marcadaErradaEm`: `null` enquanto não foi marcada.
 */
export const EscolhaAnteriorDoMedx = z
  .object({
    escolhaId: z.string(),
    unidadeNome: z.string().nullable(),
    setorNome: z.string().nullable(),
    ativaDe: z.string().nullable(),
    ativaAte: z.string().nullable(),
    cartoesAbertos: z.number().int(),
    marcadaErradaEm: z.string().nullable(),
  })
  .strict()
export type EscolhaAnteriorDoMedx = z.infer<typeof EscolhaAnteriorDoMedx>

/** A mais recente primeiro (pelo instante em que deixou de ser a ativa). */
export const EscolhasAnterioresDoMedx = z.object({ escolhas: z.array(EscolhaAnteriorDoMedx) }).strict()
export type EscolhasAnterioresDoMedx = z.infer<typeof EscolhasAnterioresDoMedx>

/**
 * O catálogo dos alertas ao Operador (R10.1). Só o tipo atravessa, com a
 * frase fixa do servidor: nenhum nome de unidade, de setor, de paciente ou de
 * outra clínica, nenhum id do MedX.
 */
export const TIPOS_DE_ALERTA_DO_MEDX = [
  'rodada_fora_do_filtro',
  'chave_da_conta_trocada',
  'troca_de_escolha',
  'mudanca_de_conta',
  'conta_ambigua',
  'conta_em_clinica_nova',
] as const
export const TipoDeAlertaDoMedx = z.enum(TIPOS_DE_ALERTA_DO_MEDX)
export type TipoDeAlertaDoMedx = z.infer<typeof TipoDeAlertaDoMedx>

/**
 * Um alerta da clínica. Um ABERTO (`vistoEm = null`) por tipo: o evento que se
 * repete soma `ocorrencias` e move `ultimaEm`; depois de visto, a próxima
 * ocorrência abre um alerta novo. Instantes UTC (ISO).
 */
export const AlertaDoMedx = z
  .object({
    id: z.string(),
    tipo: TipoDeAlertaDoMedx,
    mensagem: z.string(),
    em: z.string(),
    ultimaEm: z.string(),
    ocorrencias: z.number().int(),
    vistoEm: z.string().nullable(),
  })
  .strict()
export type AlertaDoMedx = z.infer<typeof AlertaDoMedx>

/** Os abertos primeiro, depois os vistos; o mais recente primeiro em cada grupo. Até 50. */
export const AlertasDoMedx = z.object({ alertas: z.array(AlertaDoMedx) }).strict()
export type AlertasDoMedx = z.infer<typeof AlertasDoMedx>
