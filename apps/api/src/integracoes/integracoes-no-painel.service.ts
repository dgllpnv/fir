import type {
  AgendaDoMedxNoPainel,
  AlertaDoMedx,
  AlertasDoMedx,
  AutorizacaoDoTitularEntrada,
  CatalogoDoMedxNoPainel,
  EscolhaDoMedxEntrada,
  EscolhaDoMedxGravada,
  EscolhaMarcadaComoErrada,
  EscolhasAnterioresDoMedx,
  IntegracaoNoPainel,
  LigacoesDaIntegracaoEntrada,
  ResumoDaSincronizacao,
  StatusDeCanceladoEntrada,
  StatusDoMedx,
  TermoDeIntegracaoEntrada,
  TipoDeAlertaDoMedx,
} from '@fir/contracts'
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common'
import type { Queue } from 'bullmq'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { ATIVA, DA_AGENDA, ultimosCiclos } from '../agenda/estado-da-agenda'
import { novaFilaDaAgenda } from '../agenda/fila-agenda'
import { LimitePorOrigem } from '../autenticacao/limite-por-origem'
import type { OperadorId } from '../banco/ator'
import { BancoService } from '../banco/banco.service'
import type { ClinicaId } from '../banco/clinica-id'
import { registrarNoPainel } from '../painel/painel.service'
import { SeloDeIntegracoes } from './cofre-de-integracoes'
import { JOB_TESTAR_INTEGRACAO } from './jobs'
import { alertarOperador, MENSAGENS_DOS_ALERTAS_DO_MEDX } from './medx/alertas-do-medx'
import { contaUsadaNoGrupo } from './medx/mensagens-da-conta'

/**
 * A INTEGRAÇÃO DA CLÍNICA, escrita pelo superadmin (spec `integracao-medx.md` A, ticket T1).
 *
 * Tudo roda em `comoPainel(clinica)`: a RLS da clínica vale para o operador
 * como para qualquer um, e a trigger grava a trilha DA CLÍNICA (com o segredo
 * e a impressão ocultos pela denylist). A trilha do painel recebe a mesma
 * mudança, só com campos que podem atravessar.
 *
 * A API SELA a chave e nunca a abre — não tem a privada (gate S-2). Quem
 * testa a conexão é o worker (S-1): aqui só se enfileira o pedido, com ids.
 */

export const PROVEDOR = 'medx'
/** Escopos que habilitam o faturamento (G2: a fonte se decide na calibração C.0). */
const ESCOPOS_DE_FINANCAS = ['lancamentos:read', 'faturas:read'] as const

export class SemChave extends Error {}
export class SemTermo extends Error {}
export class SemVerificacao extends Error {}
export class SemEscopoDeFinancas extends Error {}
/** R4: a agenda liga com o setor escolhido; o faturamento, com a unidade. */
export class SemEscolha extends Error {}
/** R7: a autorização do titular tem de ser da conta do MedX atual. */
export class SemAutorizacaoDoTitular extends Error {}
/**
 * R2/R3: o banco recusou a conta nesta clínica (fora do grupo, ou com outra
 * chave). Uma resposta só, sem dizer por quê nem onde (SG-4).
 */
export class ContaDoMedxNaoPodeSerUsada extends Error {}
/** R4, R7: escolher e autorizar só depois de um teste verde, que conhece a conta. */
export class SemTesteVerde extends Error {
  constructor(readonly para: 'escolher' | 'autorizar') {
    super()
  }
}
/** R4, R9: id que não está no instantâneo do último teste verde da chave atual (422). */
export class ForaDoInstantaneo extends Error {}
/** R7: trocar a unidade ou o setor sem a confirmação do titular não grava. */
export class SemConfirmacaoDoTitular extends Error {}
/** R4: a exclusividade recusou (pelo NOME do índice; nunca o `detail` do 23505). */
export class UnidadeJaEscolhida extends Error {}
export class SetorJaEscolhido extends Error {}
/** Outra UNIQUE da integração recusou: 409 genérico, sem o `detail`. */
export class ConflitoNaIntegracao extends Error {}
/** "Trocar a chave da conta" só existe para uma conta que já existe (R1). */
export class SemContaParaTrocar extends Error {}
/** A chave é a vigente de outra conta em uso (NG-1-v2, `conta_do_medx_chave_unica`). */
export class ChaveDeOutraConta extends Error {}
/** LG-7: a escolha ativa não se marca como errada; troca-se primeiro. */
export class EscolhaAtiva extends Error {}
/** LG-7: não é escolha (inativa) desta clínica. */
export class EscolhaDesconhecida extends Error {}
/** B.9: a clínica lê a agenda pelo link iCal; o MedX não liga por cima (cartões em dobro). */
export class AgendaPorIcalLigada extends Error {}
/** Os cartões da agenda precisam de um responsável: a clínica sem administrador ativo não liga. */
export class SemResponsavelDaAgenda extends Error {}
/** O alerta não é desta clínica (ou não existe). */
export class AlertaDesconhecido extends Error {}
export class TesteCedoDemais extends Error {
  constructor(readonly esperaEmSegundos: number) {
    super()
  }
}

/** O pedido do teste vai para o worker com ids e nada mais (S-1). */
export interface PedidoDeTesteDeIntegracao {
  pedir(clinicaId: string, pedidoId: string): Promise<void>
}
export const PEDIDO_DE_TESTE_DE_INTEGRACAO = Symbol('PEDIDO_DE_TESTE_DE_INTEGRACAO')

@Injectable()
export class PedidoDeTestePelaFila implements PedidoDeTesteDeIntegracao, OnModuleDestroy {
  private fila: Queue | null = null
  async pedir(clinicaId: string, pedidoId: string): Promise<void> {
    this.fila ??= novaFilaDaAgenda()
    await this.fila.add(
      JOB_TESTAR_INTEGRACAO,
      { clinicaId, pedidoId },
      { jobId: `testar-${clinicaId}`, removeOnComplete: true, removeOnFail: { count: 20 } },
    )
  }
  async onModuleDestroy(): Promise<void> {
    await this.fila?.close()
  }
}

type Linha = {
  id: string
  final_da_chave: string | null
  termo_assinado_em: string | null
  termo_assinado_por: string | null
  termo_versao: string | null
  verificacao: 'sem_chave' | 'nao_verificada' | 'ok' | 'recusada'
  verificacao_pedida_em: Date | null
  verificada_em: Date | null
  usuario_externo_nome: string | null
  usuario_externo_id: string | null
  conta_do_medx_id: string | null
  escolha_id: string | null
  escolhida_em: Date | null
  unidade_externa_id: string | null
  unidade_nome: string | null
  unidade_cidade: string | null
  setor_id: string | null
  setor_nome: string | null
  autorizacao_titular_nome: string | null
  autorizacao_assinada_por: string | null
  autorizacao_em: string | null
  autorizacao_versao: string | null
  autorizacao_conta_do_medx_id: string | null
  escopos: string[]
  unidades_externas: number
  ultimo_erro: string
  agenda_ligada: boolean
  faturamento_ligado: boolean
  meta_medida_por: 'fir' | 'medx'
  status_de_cancelado: number[]
  catalogo_de_status: StatusDoMedx[]
}

// Nunca `segredo_cifrado` (o painel nem tem SELECT nele) nem as impressões.
const COLUNAS = `id, final_da_chave, termo_assinado_em::text AS termo_assinado_em, termo_assinado_por,
  termo_versao, verificacao, verificacao_pedida_em, verificada_em, usuario_externo_nome,
  usuario_externo_id, conta_do_medx_id, escolha_id, escolhida_em,
  unidade_externa_id::text AS unidade_externa_id, unidade_nome, unidade_cidade,
  setor_id::text AS setor_id, setor_nome,
  autorizacao_titular_nome, autorizacao_assinada_por, autorizacao_em::text AS autorizacao_em, autorizacao_versao,
  autorizacao_conta_do_medx_id, escopos, unidades_externas, ultimo_erro, agenda_ligada, faturamento_ligado,
  meta_medida_por, status_de_cancelado, catalogo_de_status`

/**
 * O INSTANTÂNEO que vale (R4, R9): o do último teste VERDE da chave ATUAL, com
 * menos de 24 h. A recusa apaga o instantâneo e colar a chave também; a
 * comparação com a impressão da chave e o prazo são a segunda camada, aqui
 * no SQL — a impressão nunca chega ao JavaScript.
 */
const INSTANTANEO_VALIDO = `catalogo_do_teste c JOIN integracoes_da_clinica i ON i.clinica_id = c.clinica_id
  WHERE i.verificacao = 'ok' AND i.impressao_da_chave IS NOT NULL AND c.impressao_da_chave = i.impressao_da_chave
    AND c.testado_em > now() - interval '24 hours'`

/** O gatilho da R3 (0116), e as funções da 0118, recusam a conta com estas constraints. */
const RECUSAS_DA_CONTA = new Set(['conta_do_medx_fora_do_grupo', 'conta_do_medx_outra_chave'])
const VIOLACAO_DE_CHECK = '23514'
const VIOLACAO_DE_UNICIDADE = '23505'

/**
 * Traduz o erro de uma escrita da integração para uma exceção do domínio,
 * pelo NOME da constraint (R3, "Erros de unicidade"). Toda 23505 vira
 * exceção daqui, com mensagem própria: o `detail` dela traz os valores do
 * índice (a impressão da unidade, ids da outra clínica) e nunca sai — nem na
 * resposta, nem no log, porque o erro original não passa adiante.
 */
function recusaDaEscrita(e: unknown): Error | null {
  const erro = e as { code?: unknown; constraint?: unknown }
  const nome = typeof erro.constraint === 'string' ? erro.constraint : ''
  if (erro.code === VIOLACAO_DE_CHECK) {
    if (RECUSAS_DA_CONTA.has(nome)) return new ContaDoMedxNaoPodeSerUsada()
    if (nome === 'conta_do_medx_sem_conta') return new SemContaParaTrocar()
    if (nome === 'escolha_do_medx_ativa') return new EscolhaAtiva()
    if (nome === 'escolha_do_medx_desconhecida') return new EscolhaDesconhecida()
    return null
  }
  if (erro.code === VIOLACAO_DE_UNICIDADE) {
    if (nome === 'escolha_unidade_unica' || nome === 'escolha_unidade_unica_na_conta') return new UnidadeJaEscolhida()
    if (nome === 'escolha_setor_unico_na_conta') return new SetorJaEscolhido()
    if (nome === 'conta_do_medx_chave_unica') return new ChaveDeOutraConta()
    return new ConflitoNaIntegracao()
  }
  return null
}

/** Roda a escrita e troca a recusa do banco pela exceção do domínio (o erro do banco não passa). */
async function escrever<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    const traduzida = recusaDaEscrita(e)
    if (traduzida !== null) throw traduzida
    throw e
  }
}

const motivo = (c: pg.PoolClient, texto: string) => c.query(`SELECT set_config('app.motivo', $1, true)`, [texto])

/** NG-4: trocar a unidade é correção de configuração, e muda meses já fechados. */
export const avisoDasMetas = (unidade: string) =>
  `As metas medidas pelo MedX serão recalculadas com ${unidade}. Meses anteriores podem mudar.`

const SO_FIR: IntegracaoNoPainel = {
  provedor: 'so_fir',
  estado: 'sem_chave',
  finalDaChave: null,
  verificadaEm: null,
  usuarioExterno: null,
  contaExterna: null,
  escopos: [],
  unidades: 0,
  ligadoAgenda: false,
  ligadoFaturamento: false,
  metaMedidaPor: 'fir',
  statusDeCancelado: [],
  catalogoDeStatus: [],
  agenda: null,
  termo: null,
  ultimoErro: '',
  escolha: null,
  autorizacaoDoTitular: null,
  contaNoGrupo: null,
  temConta: false,
  clinicasDaConta: [],
}

function paraOPainel(
  l: Linha | undefined,
  agenda: AgendaDoMedxNoPainel | null,
  grupo: ContaNoGrupo,
): IntegracaoNoPainel {
  if (l === undefined) return SO_FIR
  const pedida =
    l.verificacao !== 'sem_chave' &&
    l.verificacao_pedida_em !== null &&
    (l.verificada_em === null || l.verificacao_pedida_em > l.verificada_em)
  return {
    provedor: l.final_da_chave === null ? 'so_fir' : 'medx',
    estado: pedida ? 'pedida' : l.verificacao,
    finalDaChave: l.final_da_chave,
    verificadaEm: l.verificada_em?.toISOString() ?? null,
    usuarioExterno: l.usuario_externo_nome,
    contaExterna: l.usuario_externo_id,
    escopos: l.escopos,
    unidades: l.unidades_externas,
    ligadoAgenda: l.agenda_ligada,
    ligadoFaturamento: l.faturamento_ligado,
    metaMedidaPor: l.meta_medida_por,
    statusDeCancelado: l.status_de_cancelado,
    catalogoDeStatus: l.catalogo_de_status,
    agenda,
    termo:
      l.termo_assinado_em === null
        ? null
        : { assinadoEm: l.termo_assinado_em, assinadoPor: l.termo_assinado_por!, versao: l.termo_versao! },
    ultimoErro: l.ultimo_erro,
    escolha:
      l.escolha_id === null || l.escolhida_em === null
        ? null
        : {
            escolhaId: l.escolha_id,
            escolhidaEm: l.escolhida_em.toISOString(),
            // As CHECK `escolha_da_unidade_inteira` e `escolha_do_setor_inteira`
            // garantem o nome junto com o id.
            unidade:
              l.unidade_externa_id === null
                ? null
                : { id: l.unidade_externa_id, nome: l.unidade_nome!, cidade: l.unidade_cidade },
            setor: l.setor_id === null ? null : { id: l.setor_id, nome: l.setor_nome! },
          },
    // A CHECK `autorizacao_inteira` garante os cinco campos juntos.
    autorizacaoDoTitular:
      l.autorizacao_titular_nome === null
        ? null
        : {
            titularNome: l.autorizacao_titular_nome,
            assinadaPor: l.autorizacao_assinada_por!,
            assinadaEm: l.autorizacao_em!,
            versao: l.autorizacao_versao!,
            daContaAtual: l.conta_do_medx_id !== null && l.autorizacao_conta_do_medx_id === l.conta_do_medx_id,
          },
    contaNoGrupo: grupo.frase,
    temConta: l.conta_do_medx_id !== null,
    clinicasDaConta: [...grupo.clinicas],
  }
}

type ContaNoGrupo = { readonly frase: string | null; readonly clinicas: readonly string[] }
const FORA_DO_GRUPO: ContaNoGrupo = { frase: null, clinicas: [] }

/**
 * R2: "Esta conta do MedX já é usada em Clínica X, do mesmo grupo." e, para o
 * aviso de revogação (R7, LG R-3), os nomes das outras clínicas da conta. Os
 * dois saem da MESMA chamada a `conta_do_medx_admissivel()`, que só devolve
 * nomes quando a conta é admissível: fora do grupo, nem frase nem nome
 * (SG-4). Só o painel do Operador mostra isto (LG R-5).
 */
async function contaNoGrupo(c: pg.PoolClient, l: Linha | undefined): Promise<ContaNoGrupo> {
  if (l === undefined || l.conta_do_medx_id === null) return FORA_DO_GRUPO
  const r = await c.query<{ admissivel: boolean; clinicas_do_mesmo_grupo: string[] }>(
    'SELECT admissivel, clinicas_do_mesmo_grupo FROM conta_do_medx_admissivel()',
  )
  const a = r.rows[0]
  if (a?.admissivel !== true) return FORA_DO_GRUPO
  return { frase: contaUsadaNoGrupo(a.clinicas_do_mesmo_grupo), clinicas: a.clinicas_do_mesmo_grupo }
}

async function montar(c: pg.PoolClient, l: Linha | undefined): Promise<IntegracaoNoPainel> {
  return paraOPainel(l, await agendaNoPainel(c), await contaNoGrupo(c, l))
}

/**
 * O estado técnico da agenda do MedX (spec D.2): o mesmo que a clínica vê,
 * mais nada. Só existe depois que o painel ligou a agenda do MedX uma vez.
 */
async function agendaNoPainel(c: pg.PoolClient): Promise<AgendaDoMedxNoPainel | null> {
  const r = await c.query<{
    ativa: boolean
    ultima_leitura_em: Date | null
    ultimo_sucesso_em: Date | null
    ultimo_erro: string
    ultimo_resumo: ResumoDaSincronizacao | null
  }>(
    `SELECT ${ATIVA} AS ativa, a.ultima_leitura_em, a.ultimo_sucesso_em, a.ultimo_erro, a.ultimo_resumo
       ${DA_AGENDA} WHERE a.provedor = 'medx'`,
  )
  const l = r.rows[0]
  if (l === undefined) return null
  return {
    ativa: l.ativa,
    ultimaLeituraEm: l.ultima_leitura_em?.toISOString() ?? null,
    ultimoSucessoEm: l.ultimo_sucesso_em?.toISOString() ?? null,
    ultimoErro: l.ultimo_erro,
    ultimoResumo: l.ultimo_resumo,
    ciclos: await ultimosCiclos(c),
  }
}

/**
 * Sem conta, não há escolha (CHECK `escolha_exige_conta`). O `escolha_id` é
 * do gatilho: zerar a unidade e o setor o apaga e registra a escolha anterior
 * como inativa (o relógio da retenção do faturamento dela, R10).
 */
const SEM_CONTA_NEM_ESCOLHA = `conta_do_medx_id = NULL,
  unidade_externa_id = NULL, unidade_nome = NULL, unidade_cidade = NULL, impressao_da_unidade = NULL,
  setor_id = NULL, setor_nome = NULL`

/** O que atravessa para a trilha do painel: estado, nunca segredo nem impressão. */
const resumoParaTrilha = (l: Linha) => ({
  final_da_chave: l.final_da_chave,
  verificacao: l.verificacao,
  agenda_ligada: l.agenda_ligada,
  faturamento_ligado: l.faturamento_ligado,
  meta_medida_por: l.meta_medida_por,
  termo_versao: l.termo_versao,
  // A trilha das escolhas (R10: de → para, com o nome e o `escolha_id`).
  escolha_id: l.escolha_id,
  unidade_nome: l.unidade_nome,
  setor_nome: l.setor_nome,
  autorizacao_versao: l.autorizacao_versao,
})

type LinhaDoAlerta = {
  id: string
  tipo: TipoDeAlertaDoMedx
  em: Date
  ultima_em: Date
  ocorrencias: number
  visto_em: Date | null
}
// Nunca `visto_por` na resposta: a trilha do painel diz quem viu.
const COLUNAS_DO_ALERTA = 'id, tipo, em, ultima_em, ocorrencias, visto_em'
const alertaDe = (l: LinhaDoAlerta): AlertaDoMedx => ({
  id: l.id,
  tipo: l.tipo,
  mensagem: MENSAGENS_DOS_ALERTAS_DO_MEDX[l.tipo],
  em: l.em.toISOString(),
  ultimaEm: l.ultima_em.toISOString(),
  ocorrencias: l.ocorrencias,
  vistoEm: l.visto_em?.toISOString() ?? null,
})

@Injectable()
export class IntegracoesNoPainelService {
  private readonly selo = SeloDeIntegracoes.doAmbiente()
  // S-12. Em memória: a API é um processo só (ver `LimitePorOrigem`).
  private readonly testeCurto = new LimitePorOrigem(1, 30_000)
  private readonly testeLongo = new LimitePorOrigem(10, 3_600_000)

  constructor(
    @Inject(BancoService) private readonly banco: BancoService,
    @Inject(PEDIDO_DE_TESTE_DE_INTEGRACAO) private readonly pedido: PedidoDeTesteDeIntegracao,
  ) {}

  async ler(clinicaId: ClinicaId, ator: OperadorId): Promise<IntegracaoNoPainel> {
    return this.banco.comoPainel(clinicaId, ator, async (c) =>
      montar(c, await this.linha(c)),
    )
  }

  /**
   * Colar a chave (nova ou trocada). Trocar esquece tudo o que valia para a
   * chave anterior: a conta do MedX, os escopos e as ligações — a chave nova
   * pode ser de outro usuário, e só um teste verde volta a ligar (A.5).
   */
  async gravarChave(clinicaId: ClinicaId, ator: OperadorId, chave: string): Promise<IntegracaoNoPainel> {
    const { cifrado, versao } = this.selo.selar(clinicaId, PROVEDOR, chave)
    const impressao = this.selo.impressao(PROVEDOR, chave)
    const final = SeloDeIntegracoes.finalDaChave(chave)
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c)
      // A mesma chave pode valer em outra clínica do grupo (0116, R1): a
      // recusa "chave de outra clínica" (S-6) saiu. Colar a chave esquece a
      // conta e a escolha (sem conta, não há escolha); a autorização do
      // titular fica, presa à conta dela, e volta a valer se o teste cair na
      // mesma conta. "Trocar a chave da conta", que preserva a escolha, é do T3.
      const r = await c.query<Linha>(
        `INSERT INTO integracoes_da_clinica
           (clinica_id, provedor, segredo_cifrado, segredo_versao, final_da_chave, impressao_da_chave,
            verificacao)
         VALUES ($1, $2, $3, $4, $5, $6, 'nao_verificada')
         ON CONFLICT (clinica_id) DO UPDATE SET
           segredo_cifrado = $3, segredo_versao = $4, final_da_chave = $5, impressao_da_chave = $6,
           verificacao = 'nao_verificada', verificacao_pedida_em = NULL, verificada_em = NULL,
           usuario_externo_nome = NULL, usuario_externo_id = NULL, escopos = '{}',
           unidades_externas = 0, ultimo_erro = '', agenda_ligada = false,
           faturamento_ligado = false, ${SEM_CONTA_NEM_ESCOLHA}, atualizada_em = now()
         RETURNING ${COLUNAS}`,
        [clinicaId, PROVEDOR, cifrado, versao, final, impressao],
      )
      const depois = r.rows[0]!
      await c.query('DELETE FROM catalogo_do_teste')
      await desligarAgendaDoMedx(c)
      await this.trilha(c, ator, antes === undefined ? 'criou' : 'alterou', depois.id, antes, depois,
        antes?.final_da_chave ? 'chave trocada' : 'chave cadastrada')
      return montar(c, depois)
    })
  }

  /**
   * Remover APAGA o segredo (NULL), não só desliga (A.7). O termo fica: ele é
   * prova do que foi autorizado, com retenção própria.
   */
  async removerChave(clinicaId: ClinicaId, ator: OperadorId): Promise<IntegracaoNoPainel> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c)
      if (antes === undefined) return SO_FIR
      const r = await c.query<Linha>(
        `UPDATE integracoes_da_clinica SET
           segredo_cifrado = NULL, segredo_versao = NULL, final_da_chave = NULL, impressao_da_chave = NULL,
           verificacao = 'sem_chave', verificacao_pedida_em = NULL, verificada_em = NULL,
           usuario_externo_nome = NULL, usuario_externo_id = NULL, escopos = '{}', unidades_externas = 0,
           ultimo_erro = '', agenda_ligada = false, faturamento_ligado = false, ${SEM_CONTA_NEM_ESCOLHA},
           atualizada_em = now()
         WHERE clinica_id = $1 RETURNING ${COLUNAS}`,
        [clinicaId],
      )
      const depois = r.rows[0]!
      // O instantâneo do catálogo sai junto com a chave (R9).
      await c.query('DELETE FROM catalogo_do_teste')
      await desligarAgendaDoMedx(c)
      await this.trilha(c, ator, 'removeu', depois.id, antes, depois, 'chave removida')
      return montar(c, depois)
    })
  }

  async registrarTermo(
    clinicaId: ClinicaId,
    ator: OperadorId,
    termo: TermoDeIntegracaoEntrada,
  ): Promise<IntegracaoNoPainel> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c)
      const r = await c.query<Linha>(
        `INSERT INTO integracoes_da_clinica (clinica_id, provedor, termo_assinado_em, termo_assinado_por, termo_versao)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (clinica_id) DO UPDATE SET
           termo_assinado_em = $3, termo_assinado_por = $4, termo_versao = $5, atualizada_em = now()
         RETURNING ${COLUNAS}`,
        [clinicaId, PROVEDOR, termo.assinadoEm, termo.assinadoPor, termo.versao],
      )
      const depois = r.rows[0]!
      await this.trilha(c, ator, antes === undefined ? 'criou' : 'alterou', depois.id, antes, depois,
        `termo ${termo.versao} assinado em ${termo.assinadoEm}`)
      return montar(c, depois)
    })
  }

  /** Desligar é sempre permitido. Ligar exige chave, termo, teste verde e, para o faturamento, o escopo (A.0, A.3). */
  async ligar(
    clinicaId: ClinicaId,
    ator: OperadorId,
    ligacoes: LigacoesDaIntegracaoEntrada,
  ): Promise<IntegracaoNoPainel> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c, true)
      const ligando = ligacoes.agenda || ligacoes.faturamento
      if (ligando) {
        if (antes === undefined || antes.final_da_chave === null) throw new SemChave()
        if (antes.termo_assinado_em === null) throw new SemTermo()
        if (antes.verificacao !== 'ok' || antes.usuario_externo_id === null) throw new SemVerificacao()
        const temFinancas = ESCOPOS_DE_FINANCAS.some((e) => antes.escopos.includes(e))
        if (ligacoes.faturamento && !temFinancas) throw new SemEscopoDeFinancas()
        if (
          antes.conta_do_medx_id === null ||
          (ligacoes.agenda && antes.setor_id === null) ||
          (ligacoes.faturamento && antes.unidade_externa_id === null)
        ) {
          throw new SemEscolha()
        }
        if (antes.autorizacao_conta_do_medx_id !== antes.conta_do_medx_id) throw new SemAutorizacaoDoTitular()
      }
      if (antes === undefined) return SO_FIR
      if (ligacoes.agenda) await ligarAgendaDoMedx(c, clinicaId)
      else await desligarAgendaDoMedx(c)
      const r = await escrever(() =>
        c.query<Linha>(
          // Sem faturamento, a régua volta a ser a FIR: medir pelo MedX desligado
          // deixaria toda meta nova sem percentual.
          `UPDATE integracoes_da_clinica
              SET agenda_ligada = $2, faturamento_ligado = $3,
                  meta_medida_por = CASE WHEN $3 THEN $4 ELSE 'fir' END, atualizada_em = now()
            WHERE clinica_id = $1 RETURNING ${COLUNAS}`,
          [clinicaId, ligacoes.agenda, ligacoes.faturamento, ligacoes.metaMedidaPor],
        ),
      )
      const depois = r.rows[0]!
      await this.trilha(c, ator, 'alterou', depois.id, antes, depois)
      return montar(c, depois)
    })
  }

  /** Os status do MedX que significam "cancelado" (B.8). Sem chave, nada a configurar. */
  async definirStatusDeCancelado(
    clinicaId: ClinicaId,
    ator: OperadorId,
    entrada: StatusDeCanceladoEntrada,
  ): Promise<IntegracaoNoPainel> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c, true)
      if (antes === undefined || antes.final_da_chave === null) throw new SemChave()
      const codigos = [...new Set(entrada.codigos)].sort((a, b) => a - b)
      const r = await c.query<Linha>(
        `UPDATE integracoes_da_clinica SET status_de_cancelado = $2, atualizada_em = now()
          WHERE clinica_id = $1 RETURNING ${COLUNAS}`,
        [clinicaId, codigos],
      )
      const depois = r.rows[0]!
      await this.trilha(c, ator, 'alterou', depois.id, antes, depois, `status de cancelado: ${codigos.join(', ') || 'nenhum'}`)
      return montar(c, depois)
    })
  }

  /** Marca o pedido e enfileira, só com ids. Quem fala com o MedX é o worker (S-1). */
  async pedirTeste(clinicaId: ClinicaId, ator: OperadorId): Promise<IntegracaoNoPainel> {
    const pedidoId = randomUUID()
    const saida = await this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c, true)
      if (antes === undefined || antes.final_da_chave === null) throw new SemChave()
      // O limite conta só pedido que iria de fato ao MedX: "sem chave" não gasta a vez.
      // 1 a cada 30 s por clínica; 10 por hora por clínica E por operador.
      const daClinica = `clinica:${clinicaId}`
      if (!this.testeCurto.registrar(daClinica)) throw new TesteCedoDemais(this.testeCurto.esperaEmSegundos(daClinica))
      for (const k of [daClinica, `operador:${ator.id}`]) {
        if (!this.testeLongo.registrar(k)) throw new TesteCedoDemais(this.testeLongo.esperaEmSegundos(k))
      }
      const r = await c.query<Linha>(
        `UPDATE integracoes_da_clinica SET verificacao_pedida_em = now(), atualizada_em = now()
          WHERE clinica_id = $1 RETURNING ${COLUNAS}`,
        [clinicaId],
      )
      return montar(c, r.rows[0]!)
    })
    await this.pedido.pedir(clinicaId, pedidoId)
    return saida
  }

  /**
   * O instantâneo do último teste verde da chave atual (R9), para "Qual
   * clínica do MedX é esta?". A unidade de outra clínica do mesmo grupo vem
   * com o nome dela; a tomada fora disso, só "indisponível" (SG-4). A razão
   * social só quando o nome não distingue (LG R-4). Nunca a impressão.
   */
  async catalogo(clinicaId: ClinicaId, ator: OperadorId): Promise<CatalogoDoMedxNoPainel> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const r = await c.query<{
        tipo: 'unidade' | 'setor'
        id: string
        nome: string
        municipio: string | null
        uf: string | null
        razao_social: string | null
        consultas_proximas: number | null
        testado_em: Date
      }>(
        `SELECT c.tipo, c.externo_id::text AS id, c.nome, c.municipio, c.uf, c.razao_social, c.consultas_proximas, c.testado_em
           FROM ${INSTANTANEO_VALIDO}
          ORDER BY c.tipo, c.externo_id`,
      )
      if (r.rows.length === 0) return { testadoEm: null, unidades: [], setores: [] }
      const tomadas = new Map(
        (
          await c.query<{ id: string; clinica_nome: string | null }>(
            'SELECT unidade_externa_id::text AS id, clinica_nome FROM unidades_tomadas_na_conta()',
          )
        ).rows.map((t) => [t.id, t.clinica_nome] as const),
      )
      const unidades = r.rows.filter((x) => x.tipo === 'unidade')
      const chaveDoNome = (n: string) => n.trim().toLocaleLowerCase('pt-BR')
      const repetidos = new Set(
        unidades.map((u) => chaveDoNome(u.nome)).filter((n, i, xs) => xs.indexOf(n) !== i),
      )
      return {
        testadoEm: r.rows[0]!.testado_em.toISOString(),
        unidades: unidades.map((u) => ({
          id: u.id,
          nome: u.nome,
          cidade: [u.municipio, u.uf].filter((x) => x !== null && x !== '').join(' - ') || null,
          razaoSocial: repetidos.has(chaveDoNome(u.nome)) ? u.razao_social : null,
          tomadaPor: tomadas.get(u.id) ?? null,
          indisponivel: tomadas.has(u.id),
        })),
        setores: r.rows
          .filter((x) => x.tipo === 'setor')
          .map((s) => ({ id: s.id, nome: s.nome, consultasProximas: s.consultas_proximas })),
      }
    })
  }

  /**
   * "Qual clínica do MedX é esta?" e o setor da agenda (R4, R5, R7, NG-4, LG-7).
   *
   *  - só depois do teste verde (a escolha existe dentro de uma conta);
   *  - só ids do instantâneo do último teste verde da chave atual: o nome, a
   *    cidade e a IMPRESSÃO são copiados de lá dentro do próprio UPDATE, nunca
   *    recalculados do que o cliente mandou (SG-6). Fora disso, 422;
   *  - TROCAR (havia escolha, e ela muda) exige a confirmação do titular, que
   *    vai para a trilha da clínica; sem ela, nada é gravado;
   *  - o gatilho da R3 confere a trava da conta, a chave vigente e a R2, e
   *    gera o `escolha_id`; os índices da R4 fazem a exclusividade;
   *  - gravada a escolha, o instantâneo sai (R9).
   *
   * Tirar o setor desliga a agenda; tirar a unidade desliga o faturamento (as
   * CHECK da 0116). Trocar mantém o que está ligado: a leitura por setor e por
   * unidade nova é do worker (T4, T5).
   */
  async escolher(
    clinicaId: ClinicaId,
    ator: OperadorId,
    e: EscolhaDoMedxEntrada,
  ): Promise<EscolhaDoMedxGravada> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c, true)
      if (antes === undefined || antes.verificacao !== 'ok' || antes.conta_do_medx_id === null) {
        throw new SemTesteVerde('escolher')
      }
      const vistos = await c.query<{ tipo: string }>(
        `SELECT c.tipo FROM ${INSTANTANEO_VALIDO}
            AND ((c.tipo = 'unidade' AND c.externo_id = $1::bigint) OR (c.tipo = 'setor' AND c.externo_id = $2::bigint))`,
        [e.unidadeId, e.setorId],
      )
      const viu = (tipo: string) => vistos.rows.some((v) => v.tipo === tipo)
      if ((e.unidadeId !== null && !viu('unidade')) || (e.setorId !== null && !viu('setor'))) {
        throw new ForaDoInstantaneo()
      }

      const tinha = antes.unidade_externa_id !== null || antes.setor_id !== null
      const troca = tinha && (antes.unidade_externa_id !== e.unidadeId || antes.setor_id !== e.setorId)
      if (troca && e.confirmacaoDoTitular === undefined) throw new SemConfirmacaoDoTitular()
      const porque = troca
        ? `Troca da escolha do MedX confirmada pelo titular: ${e.confirmacaoDoTitular!.confirmadaPor}, em ${e.confirmacaoDoTitular!.confirmadaEm}`
        : 'Escolha do MedX pelo Operador'

      await motivo(c, porque)
      const r = await escrever(() =>
        c.query<Linha>(
          `WITH u AS (SELECT c.* FROM ${INSTANTANEO_VALIDO} AND c.tipo = 'unidade' AND c.externo_id = $1::bigint),
                s AS (SELECT c.* FROM ${INSTANTANEO_VALIDO} AND c.tipo = 'setor' AND c.externo_id = $2::bigint)
           UPDATE integracoes_da_clinica SET
             unidade_externa_id = (SELECT externo_id FROM u),
             unidade_nome = (SELECT nome FROM u),
             unidade_cidade = (SELECT nullif(concat_ws(' - ', municipio, uf), '') FROM u),
             impressao_da_unidade = (SELECT impressao_da_unidade FROM u),
             setor_id = (SELECT externo_id FROM s),
             setor_nome = (SELECT nome FROM s),
             agenda_ligada = agenda_ligada AND $2::bigint IS NOT NULL,
             faturamento_ligado = faturamento_ligado AND $1::bigint IS NOT NULL,
             meta_medida_por = CASE WHEN faturamento_ligado AND $1::bigint IS NOT NULL THEN meta_medida_por ELSE 'fir' END,
             atualizada_em = now()
           RETURNING ${COLUNAS}`,
          [e.unidadeId, e.setorId],
        ),
      )
      await motivo(c, '')
      const depois = r.rows[0]!
      if (!depois.agenda_ligada) await desligarAgendaDoMedx(c)
      // R9: gravada a escolha, o instantâneo sai.
      await c.query('DELETE FROM catalogo_do_teste')

      let escolhaAnterior: EscolhaDoMedxGravada['escolhaAnterior'] = null
      if (antes.escolha_id !== null && depois.escolha_id !== antes.escolha_id) {
        const n = await c.query<{ n: number }>('SELECT cartoes_abertos_da_escolha_do_medx($1) AS n', [antes.escolha_id])
        escolhaAnterior = { escolhaId: antes.escolha_id, cartoesAbertos: n.rows[0]?.n ?? 0 }
      }
      const unidadeMudou =
        antes.unidade_externa_id !== null &&
        depois.unidade_externa_id !== null &&
        antes.unidade_externa_id !== depois.unidade_externa_id
      if (troca) {
        // R10.1: só o id da clínica no log; nunca o nome da unidade nem do setor.
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: troca da unidade ou do setor do MedX`)
        await alertarOperador(c, clinicaId, 'troca_de_escolha')
      }
      await this.trilha(c, ator, 'alterou', depois.id, antes, depois, porque)
      return {
        integracao: await montar(c, depois),
        avisoDasMetas: unidadeMudou ? avisoDasMetas(depois.unidade_nome!) : null,
        escolhaAnterior,
      }
    })
  }

  /**
   * A autorização do titular da conta do MedX (R7, SG-11). Só depois do teste
   * verde: ela grava QUAL conta foi autorizada, e essa é sempre a conta atual
   * da integração, lida pelo banco — nunca um id vindo do cliente.
   */
  async autorizar(
    clinicaId: ClinicaId,
    ator: OperadorId,
    a: AutorizacaoDoTitularEntrada,
  ): Promise<IntegracaoNoPainel> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c, true)
      if (antes === undefined || antes.verificacao !== 'ok' || antes.conta_do_medx_id === null) {
        throw new SemTesteVerde('autorizar')
      }
      const porque = `Autorização do titular da conta do MedX, termo ${a.versao}, assinada em ${a.assinadaEm}`
      await motivo(c, porque)
      const r = await escrever(() =>
        c.query<Linha>(
          `UPDATE integracoes_da_clinica SET
             autorizacao_titular_nome = $1, autorizacao_assinada_por = $2, autorizacao_em = $3,
             autorizacao_versao = $4, autorizacao_conta_do_medx_id = conta_do_medx_id, atualizada_em = now()
           WHERE conta_do_medx_id IS NOT NULL
           RETURNING ${COLUNAS}`,
          [a.titularNome, a.assinadaPor, a.assinadaEm, a.versao],
        ),
      )
      await motivo(c, '')
      const depois = r.rows[0]!
      await this.trilha(c, ator, 'alterou', depois.id, antes, depois, porque)
      return montar(c, depois)
    })
  }

  /**
   * "TROCAR A CHAVE DA CONTA" (R1 "Uma conta, uma chave"; SG-10, SG final 2).
   *
   * Diferente de colar a chave, que esquece a conta e a escolha: aqui a conta
   * FICA (os vínculos continuam valendo, R8), a escolha fica, a autorização
   * fica. A chave nova é selada só nesta clínica, e a vigente da conta muda
   * (função da 0118, sob a trava da conta e com a R2). As outras clínicas da
   * conta não são tocadas: pausam por derivação até o teste verde desta, na
   * mesma conta, propagar a chave para elas (worker, T2).
   *
   * A verificação volta a 'nao_verificada': é o que impede a chave nova de
   * servir de prova da conta no teste seguinte (nota do T2, SG-10). Por isso
   * as ligações desta clínica desligam (as CHECK exigem teste verde); o
   * Operador religa depois do teste.
   */
  async trocarChaveDaConta(clinicaId: ClinicaId, ator: OperadorId, chave: string): Promise<IntegracaoNoPainel> {
    const { cifrado, versao } = this.selo.selar(clinicaId, PROVEDOR, chave)
    const impressao = this.selo.impressao(PROVEDOR, chave)
    const final = SeloDeIntegracoes.finalDaChave(chave)
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const antes = await this.linha(c, true)
      if (antes === undefined || antes.conta_do_medx_id === null) throw new SemContaParaTrocar()
      const porque = 'Trocar a chave da conta do MedX: as outras clínicas da conta pausam até o teste verde'
      await motivo(c, porque)
      await escrever(() => c.query('SELECT trocar_chave_da_conta_do_medx($1)', [impressao]))
      const r = await escrever(() =>
        c.query<Linha>(
          `UPDATE integracoes_da_clinica SET
             segredo_cifrado = $1, segredo_versao = $2, final_da_chave = $3, impressao_da_chave = $4,
             verificacao = 'nao_verificada', verificacao_pedida_em = NULL, verificada_em = NULL,
             usuario_externo_nome = NULL, usuario_externo_id = NULL, escopos = '{}', ultimo_erro = '',
             agenda_ligada = false, faturamento_ligado = false, atualizada_em = now()
           RETURNING ${COLUNAS}`,
          [cifrado, versao, final, impressao],
        ),
      )
      await motivo(c, '')
      const depois = r.rows[0]!
      // O instantâneo era da chave anterior (R9).
      await c.query('DELETE FROM catalogo_do_teste')
      await desligarAgendaDoMedx(c)
      // R10.1: o alerta, só com o id da clínica.
      console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a chave da conta do MedX foi trocada; as outras clínicas da conta pausam até o teste verde`)
      await alertarOperador(c, clinicaId, 'chave_da_conta_trocada')
      await this.trilha(c, ator, 'alterou', depois.id, antes, depois, 'chave da conta trocada')
      return montar(c, depois)
    })
  }

  /**
   * "Marcar escolha como errada" (LG-7). Só uma escolha INATIVA desta
   * clínica: os cartões abertos que vieram dela entram na revisão da clínica,
   * que decide excluir ou manter (regra 27: nada some sozinho). Reentrante.
   * A regra e a escrita são da função da 0118 (o painel não lê tarefa).
   */
  async marcarEscolhaComoErrada(
    clinicaId: ClinicaId,
    ator: OperadorId,
    escolhaId: string,
    porque: string,
  ): Promise<EscolhaMarcadaComoErrada> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      await motivo(c, porque)
      const r = await escrever(() =>
        c.query<{ n: number }>('SELECT marcar_escolha_do_medx_como_errada($1, $2) AS n', [escolhaId, porque]),
      )
      await motivo(c, '')
      const n = r.rows[0]?.n ?? 0
      await registrarNoPainel(c, {
        atorTipo: 'operador',
        atorId: ator.id,
        acao: 'alterou',
        entidade: 'escolhas_erradas_do_medx',
        entidadeId: escolhaId,
        para: { escolha_id: escolhaId, cartoes_em_revisao: n },
        motivo: porque,
      })
      return { escolhaId, cartoesEmRevisao: n }
    })
  }

  /**
   * As escolhas ANTERIORES desta clínica (LG-7), para "Marcar escolha como
   * errada" depois de sair da tela da troca. A regra e a leitura são da função
   * da 0122 (o painel não lê `escolhas_inativas_do_medx` nem tarefa): só desta
   * clínica, nunca a ativa, os nomes da trilha das escolhas.
   */
  async escolhasAnteriores(clinicaId: ClinicaId, ator: OperadorId): Promise<EscolhasAnterioresDoMedx> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const r = await c.query<{
        escolha_id: string
        unidade_nome: string | null
        setor_nome: string | null
        ativa_de: Date | null
        ativa_ate: Date | null
        cartoes_abertos: number
        marcada_errada_em: Date | null
      }>('SELECT * FROM escolhas_anteriores_do_medx()')
      return {
        escolhas: r.rows.map((e) => ({
          escolhaId: e.escolha_id,
          unidadeNome: e.unidade_nome,
          setorNome: e.setor_nome,
          ativaDe: e.ativa_de?.toISOString() ?? null,
          ativaAte: e.ativa_ate?.toISOString() ?? null,
          cartoesAbertos: e.cartoes_abertos,
          marcadaErradaEm: e.marcada_errada_em?.toISOString() ?? null,
        })),
      }
    })
  }

  /** Os alertas da R10.1 desta clínica: os abertos primeiro, até 50. Só o tipo e a frase fixa. */
  async alertas(clinicaId: ClinicaId, ator: OperadorId): Promise<AlertasDoMedx> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const r = await c.query<LinhaDoAlerta>(
        `SELECT ${COLUNAS_DO_ALERTA} FROM alertas_do_medx
          WHERE clinica_id = $1
          ORDER BY visto_em IS NULL DESC, ultima_em DESC, id
          LIMIT 50`,
        [clinicaId],
      )
      return { alertas: r.rows.map(alertaDe) }
    })
  }

  /**
   * "Visto". Reentrante: marcar de novo devolve o mesmo, com o primeiro
   * instante. A trilha do painel guarda quem viu (o alerta não tem trilha de
   * banco por decisão: 0122).
   */
  async marcarAlertaVisto(clinicaId: ClinicaId, ator: OperadorId, alertaId: string): Promise<AlertaDoMedx> {
    return this.banco.comoPainel(clinicaId, ator, async (c) => {
      const r = await c.query<LinhaDoAlerta>(
        `UPDATE alertas_do_medx SET visto_em = coalesce(visto_em, now()), visto_por = coalesce(visto_por, $3)
          WHERE clinica_id = $1 AND id = $2
          RETURNING ${COLUNAS_DO_ALERTA}`,
        [clinicaId, alertaId, ator.id],
      )
      const l = r.rows[0]
      if (l === undefined) throw new AlertaDesconhecido()
      await registrarNoPainel(c, {
        atorTipo: 'operador',
        atorId: ator.id,
        acao: 'alterou',
        entidade: 'alertas_do_medx',
        entidadeId: alertaId,
        para: { tipo: l.tipo, visto_em: l.visto_em?.toISOString() ?? null },
      })
      return alertaDe(l)
    })
  }

  private async linha(c: pg.PoolClient, travar = false): Promise<Linha | undefined> {
    const r = await c.query<Linha>(
      `SELECT ${COLUNAS} FROM integracoes_da_clinica ${travar ? 'FOR UPDATE' : ''}`,
    )
    return r.rows[0]
  }

  private async trilha(
    c: pg.PoolClient,
    ator: OperadorId,
    acao: 'criou' | 'alterou' | 'removeu',
    id: string,
    antes: Linha | undefined,
    depois: Linha,
    motivo?: string,
  ): Promise<void> {
    await registrarNoPainel(c, {
      atorTipo: 'operador',
      atorId: ator.id,
      acao,
      entidade: 'integracoes_da_clinica',
      entidadeId: id,
      // Sem `de` na criação: `auditoria_sem_segredos` recusa um jsonb escalar (`null`).
      ...(antes === undefined ? {} : { de: resumoParaTrilha(antes) }),
      para: resumoParaTrilha(depois),
      ...(motivo === undefined ? {} : { motivo }),
    })
  }
}

/**
 * Ligar a agenda do MedX é dizer, na linha ÚNICA de `agendas_externas` da
 * clínica, que o provedor é o MedX (spec B.9, S-14). Com o iCal ativo, recusa:
 * as duas fontes criariam o mesmo cartão duas vezes. O responsável pelos
 * cartões fica o da linha existente; sem linha, o administrador ativo mais antigo
 * (a clínica não troca isso pela tela dela enquanto o MedX estiver ligado, D.1).
 */
async function ligarAgendaDoMedx(c: pg.PoolClient, clinicaId: ClinicaId): Promise<void> {
  const r = await c.query<{ provedor: string; ativa: boolean }>('SELECT provedor, ativa FROM agendas_externas FOR UPDATE')
  const atual = r.rows[0]
  if (atual?.provedor === 'ical' && atual.ativa) throw new AgendaPorIcalLigada()
  if (atual !== undefined) {
    await c.query(
      `UPDATE agendas_externas SET
         provedor = 'medx', url_secreta = NULL, ativa = true, atualizada_em = now(),
         ultimo_erro = CASE WHEN provedor = 'medx' THEN ultimo_erro ELSE '' END,
         ultimo_resumo = CASE WHEN provedor = 'medx' THEN ultimo_resumo ELSE NULL END`,
    )
    return
  }
  const adm = await c.query<{ id: string }>(
    'SELECT id FROM pessoas WHERE ativo AND admin ORDER BY criada_em, id LIMIT 1',
  )
  if (adm.rows[0] === undefined) throw new SemResponsavelDaAgenda()
  await c.query(
    `INSERT INTO agendas_externas (clinica_id, provedor, url_secreta, responsavel_id, ativa)
     VALUES ($1, 'medx', NULL, $2, true)`,
    [clinicaId, adm.rows[0].id],
  )
}

async function desligarAgendaDoMedx(c: pg.PoolClient): Promise<void> {
  await c.query(
    `UPDATE agendas_externas SET ativa = false, atualizada_em = now() WHERE provedor = 'medx' AND ativa`,
  )
}
