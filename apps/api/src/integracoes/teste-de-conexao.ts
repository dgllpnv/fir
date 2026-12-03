import type pg from 'pg'
import { z } from 'zod'
import { LimitePorOrigem } from '../autenticacao/limite-por-origem'
import type { BancoService } from '../banco/banco.service'
import { type ClinicaId, clinicaIdDeFonteConfiavel } from '../banco/clinica-id'
import type { AberturaDeIntegracoes, ImpressoesDeIntegracoes } from './cofre-de-integracoes'
import { alertarOperador } from './medx/alertas-do-medx'
import { nomeSeguro } from './medx/borda-do-medx'
import { ErroDoMedx, MENSAGENS_DO_MEDX } from './medx/erros'
import {
  type LeitorDoMedx,
  type Sessao,
  type SetorDoCatalogo,
  type UnidadeDoCatalogo,
  avaliarEscopos,
} from './medx/leitor-do-medx'
import { MENSAGENS_DA_CONTA_DO_MEDX } from './medx/mensagens-da-conta'

/**
 * O "TESTAR CONEXÃO", executado no worker (spec `integracao-medx` A.3–A.5;
 * spec `medx-o-que-e-desta-clinica` R1, R2, R4, R9, R11.4; gate S-1, SG-1,
 * SG-5, SG-9, SG-10, SG R-1, LG-4).
 *
 * Abre a chave (só o worker tem a privada), troca por um token e chama
 * **só** `usuario-atual`, `financas/unidades`, `agenda/setores` e, com tudo
 * verde, `agenda/catalogos` (os nomes dos status, B.8). Nunca contato.
 *
 * E CONTA as consultas de cada setor nos próximos 14 dias (ADR
 * `2026-12-03-contar-consultas-por-setor-no-teste`), para a tela sugerir o
 * setor que tem agenda: só o número, até 200, nunca um campo do agendamento.
 *
 * Com o verde, numa transação só, e só se a chave ainda for a mesma:
 *  1. resolve a CONTA do MedX pelas impressões das unidades e pela chave
 *     (`resolver_conta_do_medx`, R1). Impressões de duas contas: "Conta do
 *     MedX ambígua", recusada, nada se funde;
 *  2. grava a conta na integração. O gatilho da R3 confere a chave vigente e
 *     a R2; a recusa dele, e a de `conta_do_medx_admissivel()`, viram UMA das
 *     mensagens da R1/R2, sem nome de clínica (SG-4);
 *  3. a escolha (unidade e setor) só sobrevive se o teste a viu (R1, R4);
 *  4. grava o INSTANTÂNEO do catálogo (R9), que substitui o anterior;
 *  5. a escolha automática da R11.4, quando cabe.
 *
 * Depois do commit, se a chave testada é a vigente e outras clínicas da conta
 * ainda têm a antiga, ela é PROPAGADA (SG-10): selada de novo para cada uma,
 * no `comoIntegracoes` dela, e a sessão do MedX de todas é esquecida (R-6).
 *
 * A rede fica FORA da transação: ler o segredo, soltar o banco, falar com o
 * MedX, e gravar numa segunda transação **só se a chave ainda for a mesma**.
 *
 * O documento da unidade existe só dentro do leitor, para a impressão. Nada
 * daqui grava ou loga documento, CNES, endereço ou telefone; o log tem só
 * contagens e ids de clínica.
 */
export type ResultadoDoTeste = 'ok' | 'recusada' | 'sem-chave' | 'chave-mudou' | 'limite'

const PROVEDOR = 'medx'
const ESCOPO_SEGURO = /^[a-z][a-z:._]{0,39}$/
/** Constraints com que o banco recusa a conta nesta clínica (R1, R2, R3). */
const RECUSA_DO_GATILHO: Readonly<Record<string, MotivoDaRecusa>> = {
  conta_do_medx_fora_do_grupo: 'nao_pode_usar',
  conta_do_medx_outra_chave: 'outra_chave',
  // A chave é a vigente de OUTRA conta e as unidades caíram nesta: a mesma
  // chave apontaria para duas contas (NG-1-v2).
  conta_do_medx_chave_unica: 'ambigua',
}

type MotivoDaRecusa = keyof typeof MENSAGENS_DA_CONTA_DO_MEDX
type StatusDoCatalogo = { id: number; nome: string }
type Verde = {
  tipo: 'ok'
  usuarioId: string
  nome: string
  escopos: string[]
  unidades: UnidadeDoCatalogo[]
  /**
   * Unidade sem documento: impressão de hoje → a de antes (ADR
   * `2026-12-03-unidade-sem-documento-do-medx`). Só para a escolha gravada
   * com a antiga sobreviver; nunca vai ao resolver da conta.
   */
  antigas: ReadonlyMap<string, string>
  setores: SetorDoCatalogo[]
  /** `null`: o catálogo de status não veio; fica o que já estava guardado. */
  catalogo: StatusDoCatalogo[] | null
  /** Consultas por setor (id → número, até o teto). Setor fora do mapa: não contado. */
  consultas: ReadonlyMap<string, number>
}

/** A janela da contagem por setor, o teto por setor e quantos setores, no máximo, são contados. */
export const DIAS_DA_CONTAGEM = 14
export const TETO_DA_CONTAGEM = 200
export const MAXIMO_DE_SETORES_CONTADOS = 20
type Recusa = { tipo: 'recusada'; erro: string; escopos: string[]; unidades: number; nome: string | null }
type Verificacao = Verde | Recusa

type Guardado = {
  segredo_cifrado: Buffer | null
  segredo_versao: number | null
  impressao_da_chave: string | null
  conta_do_medx_id: string | null
}
type Antes = {
  conta_do_medx_id: string | null
  escopos: string[]
  verificacao: string
  unidade_externa_id: string | null
  impressao_da_unidade: string | null
  setor_id: string | null
  termo_assinado_em: string | null
  autorizacao_conta_do_medx_id: string | null
}

/** O limite por conta (SG R-1). Em memória: o worker é um processo só, com concorrência 1. */
export type LimitesDoTeste = { readonly curto: LimitePorOrigem; readonly longo: LimitePorOrigem }
export const limitesDoTestePorConta = (): LimitesDoTeste => ({
  curto: new LimitePorOrigem(4, 60_000),
  longo: new LimitePorOrigem(20, 3_600_000),
})

class RecusaDaConta extends Error {
  constructor(readonly motivo: MotivoDaRecusa) {
    super(motivo)
  }
}

// Lista branca: só `status`, e de cada um só id e nome. Tipos, setores e
// profissionais do catálogo não entram (minimização, B.0).
const Catalogo = z.object({
  status: z.array(z.object({ id: z.number().int().min(0).max(32767), nome: z.string().nullable().optional() })).max(500),
})

/** Nome de escopo vem do MedX: só o formato conhecido entra na mensagem, e no máximo seis. */
const listar = (xs: readonly string[]): string =>
  xs.filter((x) => ESCOPO_SEGURO.test(x) || x === 'lancamentos:read ou faturas:read').slice(0, 6).join(', ')

const escoposSeguros = (xs: readonly string[]) => xs.filter((x) => ESCOPO_SEGURO.test(x)).slice(0, 30)

/** A escolha sobrevive ao teste se ele viu a unidade (pela impressão) e o setor (pelo id) escolhidos (R1, R4). */
function escolhaSobrevive(
  l: { impressao_da_unidade: string | null; setor_id: string | null },
  v: Pick<Verde, 'unidades' | 'antigas' | 'setores'>,
): boolean {
  const unidadeVista =
    l.impressao_da_unidade === null ||
    v.unidades.some((u) => u.impressao === l.impressao_da_unidade || v.antigas.get(u.impressao) === l.impressao_da_unidade)
  const setorVisto = l.setor_id === null || v.setores.some((s) => s.id === l.setor_id)
  return unidadeVista && setorVisto
}

/**
 * Os status que, pelo NOME, são desmarcação ("Desmarcado", "Cancelado pelo
 * paciente"). Só preenchem o passo 8 quando ele está VAZIO: sem nenhum, uma
 * consulta desmarcada no MedX nunca vira "cancelado" na FIR (o Núcleo GA
 * estava assim em 02/12/2026). A escolha de quem configurou nunca é trocada.
 */
export function cancelamentosPadrao(catalogo: readonly StatusDoCatalogo[]): number[] {
  const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  return catalogo.filter((s) => /(^|[^a-z])(desmarc|cancel)/.test(semAcento(s.nome))).map((s) => s.id)
}

const SEM_ESCOLHA = `unidade_externa_id = NULL, unidade_nome = NULL, unidade_cidade = NULL, impressao_da_unidade = NULL,
  setor_id = NULL, setor_nome = NULL, agenda_ligada = false, faturamento_ligado = false`

const motivo = (c: pg.PoolClient, texto: string) => c.query(`SELECT set_config('app.motivo', $1, true)`, [texto])

export class TesteDeConexao {
  constructor(
    private readonly banco: BancoService,
    private readonly abertura: AberturaDeIntegracoes,
    private readonly leitor: LeitorDoMedx,
    private readonly impressoes: ImpressoesDeIntegracoes,
    private readonly limites: LimitesDoTeste = limitesDoTestePorConta(),
    private readonly agora: () => Date = () => new Date(),
  ) {}

  async executar(clinicaId: ClinicaId): Promise<ResultadoDoTeste> {
    const guardado = await this.banco.comoIntegracoes(clinicaId, async (c) => {
      // LG-4: o worker apaga os instantâneos de mais de 24 h no início de todo teste.
      await c.query(`DELETE FROM catalogo_do_teste WHERE testado_em < now() - interval '24 hours'`)
      const r = await c.query<Guardado>(
        'SELECT segredo_cifrado, segredo_versao, impressao_da_chave, conta_do_medx_id FROM integracoes_da_clinica',
      )
      return r.rows[0]
    })
    if (!guardado?.segredo_cifrado || guardado.segredo_versao === null || guardado.impressao_da_chave === null) {
      return 'sem-chave'
    }
    const impressao = guardado.impressao_da_chave

    // SG R-1: com N clínicas na mesma conta, o limite por clínica da API vale
    // N vezes contra o MESMO usuário do MedX. Este conta pela chave (a mesma
    // chave é a mesma conta) e pela conta, quando já é conhecida.
    if (!this.dentroDoLimite([`chave:${impressao}`, ...(guardado.conta_do_medx_id ? [`conta:${guardado.conta_do_medx_id}`] : [])])) {
      console.warn(`[integracoes] clínica ${clinicaId}: teste recusado pelo limite da conta do MedX`)
      return this.gravarLimite(clinicaId, impressao)
    }

    // O AAD leva a clínica do CONTEXTO desta leitura, nunca a da linha (S-3).
    const chave = this.abertura.abrir(clinicaId, PROVEDOR, guardado.segredo_cifrado, guardado.segredo_versao)
    if (chave === null) {
      console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a chave guardada não abriu`)
      return this.gravarRecusa(clinicaId, impressao, {
        tipo: 'recusada',
        erro: MENSAGENS_DO_MEDX.chave_invalida,
        escopos: [],
        unidades: 0,
        nome: null,
      })
    }

    const v = await this.verificar(clinicaId, impressao, chave)
    if (v.tipo === 'recusada') return this.gravarRecusa(clinicaId, impressao, v)
    const r = await this.gravarVerde(clinicaId, impressao, v)
    if (r.tipo !== 'ok') return r.tipo
    if (guardado.conta_do_medx_id === null) this.dentroDoLimite([`conta:${r.conta}`])
    await this.propagar(clinicaId, r.conta, impressao, chave, v, r.outras)
    return 'ok'
  }

  private dentroDoLimite(chaves: readonly string[]): boolean {
    return chaves.every((k) => this.limites.curto.registrar(k) && this.limites.longo.registrar(k))
  }

  private async verificar(clinicaId: string, impressao: string, chave: string): Promise<Verificacao> {
    // Em que passo o teste parou: só o NOME do passo vai para o log (nunca a
    // resposta do MedX). Sem isto, "formato inesperado" não dizia onde.
    let passo = 'token'
    try {
      const s = await this.leitor.sessao(clinicaId, impressao, chave)
      passo = 'usuario'
      const u = await this.leitor.usuarioAtual(s)
      const escopos = [...s.escopos]
      // Só o que FALTA recusa. Permissão a mais (escrita, prontuário) não
      // impede: o leitor só faz GET, e o teste "só leitura" garante isso (ADR
      // `2026-11-17-chave-do-medx-como-a-clinica-tem`).
      const { faltam } = avaliarEscopos(escopos, { faturamento: false })
      if (faltam.length > 0) {
        return { tipo: 'recusada', erro: `Falta permissão no MedX: ${listar(faltam)}.`, escopos, unidades: 0, nome: u.nome }
      }
      const { sobram } = avaliarEscopos(escopos, { faturamento: true })
      if (sobram.length > 0) {
        console.log(`[integracoes] clínica ${clinicaId}: o usuário do MedX tem ${sobram.length} permissão(ões) que a integração não usa`)
      }
      passo = 'unidades'
      // O documento entra só no HMAC da impressão (R1), dentro do leitor.
      const antigas = new Map<string, string>()
      const { unidades, empresas } = await this.leitor.catalogoDeUnidades(s, (id, documento) => {
        const nova = this.impressoes.daUnidade(PROVEDOR, id, documento, u.id)
        if ((documento ?? '').replace(/\D/g, '') === '') antigas.set(nova, this.impressoes.daUnidadeSemDocumentoAntiga(PROVEDOR, id))
        return nova
      })
      if (unidades.length === 0) {
        return { tipo: 'recusada', erro: 'O usuário do MedX não alcança nenhuma unidade.', escopos, unidades: 0, nome: u.nome }
      }
      // Documentos diferentes NÃO recusam (ADR 2026-11-24): a escolha da
      // unidade (R4) é que separa o que é desta clínica. Só a contagem no log.
      if (empresas > 1) {
        console.log(`[integracoes] clínica ${clinicaId}: ${unidades.length} unidade(s) do MedX com ${empresas} documentos diferentes`)
      }
      passo = 'setores'
      const setores = await this.leitor.catalogoDeSetores(s)
      return {
        tipo: 'ok',
        usuarioId: u.id,
        nome: u.nome,
        escopos,
        unidades,
        antigas,
        setores,
        catalogo: await this.catalogo(clinicaId, s),
        consultas: await this.contarPorSetor(clinicaId, s, setores),
      }
    } catch (e) {
      this.leitor.esquecer(clinicaId)
      // Só o código do catálogo atravessa; qualquer outra coisa vira "contrato".
      const codigo = e instanceof ErroDoMedx ? e.codigo : 'contrato'
      if (codigo === 'recusada') console.warn(`[integracoes] ALERTA clínica ${clinicaId}: o MedX recusou a chave`)
      else console.warn(`[integracoes] clínica ${clinicaId}: o teste de conexão parou no passo "${passo}" (${codigo})`)
      return { tipo: 'recusada', erro: MENSAGENS_DO_MEDX[codigo], escopos: [], unidades: 0, nome: null }
    }
  }

  /** Não derruba o teste: sem catálogo, a escolha de status continua com o que havia. */
  private async catalogo(clinicaId: string, s: Sessao): Promise<StatusDoCatalogo[] | null> {
    try {
      const c = await this.leitor.obter(s, '/agenda/catalogos', Catalogo)
      const vistos = new Set<number>()
      const status: StatusDoCatalogo[] = []
      for (const x of c.status) {
        if (vistos.has(x.id)) continue
        vistos.add(x.id)
        status.push({ id: x.id, nome: nomeSeguro(x.nome).slice(0, 60) || `Status ${x.id}` })
      }
      return status.sort((a, b) => a.id - b.id).slice(0, 50)
    } catch (e) {
      const codigo = e instanceof ErroDoMedx ? e.codigo : 'contrato'
      console.warn(`[integracoes] clínica ${clinicaId}: o catálogo de status não veio (${codigo})`)
      return null
    }
  }

  /**
   * Quantas consultas cada setor tem nos próximos dias. Não derruba o teste:
   * qualquer falha (o limite do MedX, inclusive) para a contagem ali, e os
   * setores que faltam ficam "não contados" — a tela só não sugere por eles.
   */
  private async contarPorSetor(clinicaId: string, s: Sessao, setores: readonly SetorDoCatalogo[]): Promise<Map<string, number>> {
    const r = new Map<string, number>()
    if (setores.length > MAXIMO_DE_SETORES_CONTADOS) {
      console.log(`[integracoes] clínica ${clinicaId}: ${setores.length} setores; a contagem de consultas fica de fora`)
      return r
    }
    const de = this.agora()
    const ate = new Date(de.getTime() + DIAS_DA_CONTAGEM * 86_400_000)
    for (const x of setores) {
      try {
        r.set(x.id, await this.leitor.contarConsultas(s, x.id, de, ate, TETO_DA_CONTAGEM))
      } catch (e) {
        const codigo = e instanceof ErroDoMedx ? e.codigo : 'contrato'
        console.warn(`[integracoes] clínica ${clinicaId}: a contagem de consultas por setor parou (${codigo})`)
        break
      }
    }
    return r
  }

  /** O limite não é veredito sobre a chave: a verificação e as ligações ficam; só o pedido é respondido. */
  private async gravarLimite(clinicaId: ClinicaId, impressao: string): Promise<ResultadoDoTeste> {
    const r = await this.banco.comoIntegracoes(clinicaId, (c) =>
      c.query(
        `UPDATE integracoes_da_clinica SET verificada_em = now(), ultimo_erro = $2, atualizada_em = now()
          WHERE impressao_da_chave = $1`,
        [impressao, MENSAGENS_DA_CONTA_DO_MEDX.limite],
      ),
    )
    return r.rowCount === 0 ? 'chave-mudou' : 'limite'
  }

  private async gravarRecusa(clinicaId: ClinicaId, impressao: string, v: Recusa): Promise<ResultadoDoTeste> {
    const r = await this.banco.comoIntegracoes(clinicaId, async (c) => {
      const antes = await c.query<Antes>(
        'SELECT escopos, verificacao FROM integracoes_da_clinica WHERE impressao_da_chave = $1 FOR UPDATE',
        [impressao],
      )
      if (antes.rows[0] === undefined) return false
      this.alertarEscopos(clinicaId, antes.rows[0], v.escopos)
      await this.recusarNa(c, impressao, v)
      return true
    })
    return r ? 'recusada' : 'chave-mudou'
  }

  /**
   * Recusada desliga as ligações (a CHECK exige teste verde para ligar) e
   * apaga o instantâneo: o teste seguinte substitui o anterior (R9).
   */
  private async recusarNa(c: pg.PoolClient, impressao: string, v: Recusa): Promise<void> {
    await c.query(
      `UPDATE integracoes_da_clinica SET
         verificacao = 'recusada', verificada_em = now(), usuario_externo_nome = $2, usuario_externo_id = NULL,
         escopos = $3, unidades_externas = $4, ultimo_erro = $5,
         agenda_ligada = false, faturamento_ligado = false, atualizada_em = now()
       WHERE impressao_da_chave = $1`,
      [impressao, v.nome, escoposSeguros(v.escopos), v.unidades, v.erro.slice(0, 300)],
    )
    await c.query('DELETE FROM catalogo_do_teste')
  }

  private alertarEscopos(clinicaId: string, antes: Pick<Antes, 'escopos' | 'verificacao'>, escopos: readonly string[]): void {
    if (antes.verificacao === 'ok' && antes.escopos.join(' ') !== escopos.join(' ')) {
      // A7: alguém mudou as permissões do usuário no MedX desde o último teste.
      console.warn(`[integracoes] ALERTA clínica ${clinicaId}: os escopos mudaram desde o último teste`)
    }
  }

  private async gravarVerde(
    clinicaId: ClinicaId,
    impressao: string,
    v: Verde,
  ): Promise<{ tipo: 'ok'; conta: string; outras: string[] } | { tipo: 'recusada' | 'chave-mudou' }> {
    return this.banco.comoIntegracoes(clinicaId, async (c) => {
      const r = await c.query<Antes>(
        `SELECT conta_do_medx_id, escopos, verificacao, unidade_externa_id::text AS unidade_externa_id,
                impressao_da_unidade, setor_id::text AS setor_id, termo_assinado_em::text AS termo_assinado_em,
                autorizacao_conta_do_medx_id
           FROM integracoes_da_clinica WHERE impressao_da_chave = $1 FOR UPDATE`,
        [impressao],
      )
      const antes = r.rows[0]
      if (antes === undefined) return { tipo: 'chave-mudou' as const }
      this.alertarEscopos(clinicaId, antes, v.escopos)
      const recusar = async (m: MotivoDaRecusa) => {
        await this.recusarNa(c, impressao, {
          tipo: 'recusada',
          erro: MENSAGENS_DA_CONTA_DO_MEDX[m],
          escopos: v.escopos,
          unidades: v.unidades.length,
          nome: v.nome,
        })
        return { tipo: 'recusada' as const }
      }

      // 1. A conta (R1, SG-9): pelas impressões vistas e, quando esta chave
      //    já foi PROVADA nesta conta (o último teste dela aqui foi verde),
      //    também pela chave (NG-1-v2) — é o que segura na conta a unidade
      //    cujo documento mudou no MedX. A chave recém-colada, ou trocada por
      //    "Trocar a chave da conta", não serve de prova: um token de outra
      //    conta juntaria as unidades dela a esta (SG-10).
      const provada = antes.verificacao === 'ok' && antes.conta_do_medx_id !== null
      await c.query('SAVEPOINT resolver_conta')
      const resolvida = await c.query<{ id: string | null }>('SELECT resolver_conta_do_medx($1::text[], $2) AS id', [
        v.unidades.map((u) => u.impressao),
        provada ? impressao : null,
      ])
      const conta = resolvida.rows[0]?.id ?? null
      if (conta === null) {
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: conta do MedX ambígua (unidades em duas contas)`)
        // R10.1: na mesma transação da recusa, que é gravada (não lança).
        await alertarOperador(c, clinicaId, 'conta_ambigua')
        return recusar('ambigua')
      }
      // A mesma chave aponta sempre para a mesma conta (NG-1-v2). A integração
      // só muda de conta quando a chave é colada de novo (o painel esquece a
      // conta); um teste que cai em outra conta não propaga nada (R1, passo 4).
      if (antes.conta_do_medx_id !== null && antes.conta_do_medx_id !== conta) {
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: o teste caiu em outra conta do MedX`)
        // Nada do que este teste viu fica: nem a conta que o resolver acabou
        // de criar para essas unidades, nem as impressões juntadas a ela.
        await c.query('ROLLBACK TO SAVEPOINT resolver_conta')
        return recusar('outra_conta')
      }
      const mudouDeConta = antes.autorizacao_conta_do_medx_id !== null && antes.autorizacao_conta_do_medx_id !== conta
      if (mudouDeConta) {
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a clínica mudou de conta do MedX; a autorização do titular não vale para a nova`)
      }

      // 2 e 3. A conta na integração, e a escolha que o teste não viu sai.
      const temEscolha = antes.unidade_externa_id !== null || antes.setor_id !== null
      const sobrevive = !temEscolha || escolhaSobrevive(antes, v)
      await c.query('SAVEPOINT conta_do_medx')
      try {
        if (!sobrevive) await motivo(c, 'A escolha não sobreviveu ao teste da chave: confira qual clínica do MedX é esta')
        await c.query(
          `UPDATE integracoes_da_clinica SET
             verificacao = 'ok', verificada_em = now(), usuario_externo_nome = $2, usuario_externo_id = $3,
             escopos = $4, unidades_externas = $5, ultimo_erro = $6, conta_do_medx_id = $7,
             catalogo_de_status = coalesce($8::jsonb, catalogo_de_status),
             status_de_cancelado = CASE WHEN cardinality(status_de_cancelado) = 0 THEN $9::smallint[]
                                        ELSE status_de_cancelado END,
             ${sobrevive ? '' : `${SEM_ESCOLHA},`}
             atualizada_em = now()
           WHERE impressao_da_chave = $1`,
          [
            impressao,
            v.nome,
            v.usuarioId,
            escoposSeguros(v.escopos),
            v.unidades.length,
            sobrevive ? '' : MENSAGENS_DA_CONTA_DO_MEDX.confira_a_escolha,
            conta,
            v.catalogo === null ? null : JSON.stringify(v.catalogo),
            v.catalogo === null ? [] : cancelamentosPadrao(v.catalogo),
          ],
        )
        if (!sobrevive) await motivo(c, '')
        // O gatilho só confere a R2 quando a conta, a chave ou a escolha
        // mudam; a função confere sempre, inclusive a chave vigente.
        const adm = await c.query<{ admissivel: boolean; motivo: string | null }>(
          'SELECT admissivel, motivo FROM conta_do_medx_admissivel()',
        )
        const a = adm.rows[0]
        if (a?.admissivel !== true) throw new RecusaDaConta(a?.motivo === 'outra_chave' ? 'outra_chave' : 'nao_pode_usar')
      } catch (e) {
        const m = e instanceof RecusaDaConta ? e.motivo : recusaDoBanco(e)
        // O worker loga só a `message` (nunca o `detail`, que traz valores).
        if (m === null) throw e
        await c.query('ROLLBACK TO SAVEPOINT conta_do_medx')
        return recusar(m)
      }
      if (!sobrevive) console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a escolha da unidade ou do setor saiu; confira qual clínica do MedX é esta`)
      // R10.1: só depois que a conta nova foi de fato gravada (uma recusa acima
      // volta ao SAVEPOINT, e aí não houve mudança).
      if (mudouDeConta) await alertarOperador(c, clinicaId, 'mudanca_de_conta')

      // 4. O instantâneo do catálogo (R9): substitui o anterior.
      await c.query('DELETE FROM catalogo_do_teste')
      await c.query(
        `INSERT INTO catalogo_do_teste
           (clinica_id, provedor, tipo, externo_id, nome, municipio, uf, razao_social, impressao_da_unidade, impressao_da_chave,
            consultas_proximas)
         SELECT $1, $2, x.tipo, x.id::bigint, x.nome, x.municipio, x.uf, x.razao_social, x.impressao, $3, x.consultas
           FROM jsonb_to_recordset($4::jsonb)
             AS x(tipo text, id text, nome text, municipio text, uf text, razao_social text, impressao text, consultas int)`,
        [
          clinicaId,
          PROVEDOR,
          impressao,
          JSON.stringify([
            ...v.unidades.map((u) => ({
              tipo: 'unidade',
              id: u.id,
              nome: u.nome,
              municipio: u.municipio,
              uf: u.uf,
              razao_social: u.razaoSocial,
              impressao: u.impressao,
            })),
            ...v.setores.map((s) => ({ tipo: 'setor', id: s.id, nome: s.nome, consultas: v.consultas.get(s.id) ?? null })),
          ]),
        ],
      )

      const daConta = await c.query<{ id: string }>('SELECT x::text AS id FROM clinicas_da_conta() x')
      const outras = daConta.rows.map((l) => l.id).filter((id) => id !== clinicaId)
      if (antes.conta_do_medx_id === null && outras.length > 0) {
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a mesma conta do MedX ligada numa clínica nova (${outras.length} outra(s) na conta)`)
        await alertarOperador(c, clinicaId, 'conta_em_clinica_nova')
      }

      // 5. A escolha automática (R11.4): só para quem ainda não escolheu. A
      //    escolha que o teste não viu espera o Operador conferir (R4).
      if (
        !temEscolha &&
        v.unidades.length === 1 &&
        v.setores.length === 1 &&
        outras.length === 0 &&
        antes.termo_assinado_em !== null &&
        antes.autorizacao_conta_do_medx_id === conta
      ) {
        await this.escolherSozinho(c, clinicaId, impressao)
      }
      return { tipo: 'ok' as const, conta, outras }
    })
  }

  /**
   * R11.4: a conta tem uma unidade e um setor, não está em outra clínica, e o
   * termo já tem a autorização do titular desta conta. A escolha é copiada do
   * instantâneo (SG-6), passa pelos gatilhos da R3, vai para a trilha como
   * "automática" e ganha o seu `escolha_id`. Gravada a escolha, o instantâneo
   * sai (R9). Se a exclusividade recusar, fica para o Operador escolher.
   */
  private async escolherSozinho(c: pg.PoolClient, clinicaId: string, impressao: string): Promise<void> {
    await c.query('SAVEPOINT escolha_automatica')
    try {
      await motivo(c, 'Escolha automática: a conta do MedX tem uma unidade e um setor (R11.4)')
      const r = await c.query(
        `UPDATE integracoes_da_clinica i SET
           unidade_externa_id = u.externo_id, unidade_nome = u.nome,
           unidade_cidade = nullif(concat_ws(' - ', u.municipio, u.uf), ''),
           impressao_da_unidade = u.impressao_da_unidade,
           setor_id = s.externo_id, setor_nome = s.nome, atualizada_em = now()
          FROM catalogo_do_teste u, catalogo_do_teste s
         WHERE u.tipo = 'unidade' AND s.tipo = 'setor' AND u.impressao_da_chave = $1 AND s.impressao_da_chave = $1
           AND i.impressao_da_chave = $1 AND i.unidade_externa_id IS NULL AND i.setor_id IS NULL`,
        [impressao],
      )
      await motivo(c, '')
      if (r.rowCount === 1) {
        await c.query('DELETE FROM catalogo_do_teste')
        console.log(`[integracoes] clínica ${clinicaId}: escolha automática da unidade e do setor do MedX (R11.4)`)
      }
    } catch (e) {
      if ((e as { code?: string }).code !== '23505' && recusaDoBanco(e) === null) throw e
      await c.query('ROLLBACK TO SAVEPOINT escolha_automatica')
      console.warn(`[integracoes] clínica ${clinicaId}: a escolha automática foi recusada pela exclusividade; o Operador escolhe`)
    }
  }

  /**
   * SG-10: a chave testada é a vigente da conta (senão a conta não seria
   * admissível); toda outra clínica da conta que ainda tem outra chave recebe
   * esta, selada para ela, com o resultado deste teste (é a mesma chave, logo
   * o mesmo usuário e os mesmos escopos). Cada uma no seu `comoIntegracoes`,
   * pelos gatilhos e com trilha. Uma que falha não impede as outras; o teste
   * seguinte tenta de novo (reentrante: quem já tem a chave é pulado).
   */
  private async propagar(
    origem: ClinicaId,
    conta: string,
    impressao: string,
    chave: string,
    v: Verde,
    outras: readonly string[],
  ): Promise<void> {
    let propagadas = 0
    let falhas = 0
    for (const id of outras) {
      // O id vem de `clinicas_da_conta()`, a função SECURITY DEFINER da 0116
      // que lê as integrações da própria conta (FK para `clinicas`).
      const clinica = clinicaIdDeFonteConfiavel(id)
      try {
        const feita = await this.banco.comoIntegracoes(clinica, async (c) => {
          const r = await c.query<{
            conta_do_medx_id: string | null
            impressao_da_chave: string | null
            impressao_da_unidade: string | null
            setor_id: string | null
          }>(
            `SELECT conta_do_medx_id, impressao_da_chave, impressao_da_unidade, setor_id::text AS setor_id
               FROM integracoes_da_clinica FOR UPDATE`,
          )
          const l = r.rows[0]
          if (l === undefined || l.conta_do_medx_id !== conta || l.impressao_da_chave === impressao) return false
          const selado = this.abertura.selar(clinica, PROVEDOR, chave)
          const sobrevive = escolhaSobrevive(l, v)
          await motivo(c, 'Chave da conta do MedX propagada depois do teste verde noutra clínica da conta (SG-10)')
          await c.query(
            `UPDATE integracoes_da_clinica SET
               segredo_cifrado = $2, segredo_versao = $3, final_da_chave = $4, impressao_da_chave = $5,
               verificacao = 'ok', verificada_em = now(), usuario_externo_nome = $6, usuario_externo_id = $7,
               escopos = $8, unidades_externas = $9, ultimo_erro = $10,
               catalogo_de_status = coalesce($11::jsonb, catalogo_de_status),
               ${sobrevive ? '' : `${SEM_ESCOLHA},`}
               atualizada_em = now()
             WHERE conta_do_medx_id = $1`,
            [
              conta,
              selado.cifrado,
              selado.versao,
              chave.slice(-4),
              impressao,
              v.nome,
              v.usuarioId,
              escoposSeguros(v.escopos),
              v.unidades.length,
              sobrevive ? '' : MENSAGENS_DA_CONTA_DO_MEDX.confira_a_escolha,
              v.catalogo === null ? null : JSON.stringify(v.catalogo),
            ],
          )
          await motivo(c, '')
          // O instantâneo desta clínica era da chave antiga.
          await c.query('DELETE FROM catalogo_do_teste')
          return true
        })
        if (feita) propagadas++
      } catch {
        // Nunca o erro do banco no log (o `detail` traz valores).
        falhas++
      }
    }
    if (propagadas > 0) {
      // R-6: nenhuma clínica da conta continua com a sessão da chave antiga.
      for (const id of [origem, ...outras]) this.leitor.esquecer(id)
      console.warn(`[integracoes] ALERTA clínica ${origem}: a chave da conta do MedX foi propagada para ${propagadas} clínica(s)`)
    }
    if (falhas > 0) console.error(`[integracoes] clínica ${origem}: a propagação da chave falhou em ${falhas} clínica(s)`)
  }
}

/** O erro do banco que é uma recusa da conta, pelo NOME da constraint; o resto, `null`. */
function recusaDoBanco(e: unknown): MotivoDaRecusa | null {
  const erro = e as { code?: unknown; constraint?: unknown }
  if ((erro.code !== '23514' && erro.code !== '23505') || typeof erro.constraint !== 'string') return null
  return RECUSA_DO_GATILHO[erro.constraint] ?? null
}
