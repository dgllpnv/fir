import { inicioDoDia, podeConsiderarRemocoes, somarDias } from '@fir/domain'
import { z } from 'zod'
import {
  type AgendaDaClinica,
  type AgendaProvider,
  type ContagensDoCiclo,
  FalhaDaLeitura,
  type JanelaDaRodada,
  type LeituraDaAgenda,
} from '../../agenda/agenda-provider'
import type { CompromissoLido } from '../../agenda/leitor-ical'
import { SISTEMA } from '../../banco/ator'
import type { BancoService } from '../../banco/banco.service'
import type { ClinicaId } from '../../banco/clinica-id'
import type { AberturaDeIntegracoes, ImpressoesDeIntegracoes } from '../cofre-de-integracoes'
import { alertarOperadorAParte } from './alertas-do-medx'
import { idDoMedx, instanteDoMedx, nomeSeguro, relogioDoMedx, telefoneSeguro } from './borda-do-medx'
import { ErroDoMedx, MENSAGENS_DO_MEDX } from './erros'
import { type LeitorDoMedx, Pagina, type Sessao } from './leitor-do-medx'
import { MENSAGENS_DA_CONTA_DO_MEDX } from './mensagens-da-conta'
import { RitmoDaContaDoMedx } from './ritmo-da-conta'

/**
 * A AGENDA DO MEDX como `AgendaProvider` (spec integracao-medx B; ticket T4).
 *
 * Só LÊ, e entrega à conciliação comum uma lista de compromissos já com o
 * paciente em campos. O que importa, e onde está:
 *
 *  - **lista branca (B.0):** os esquemas declaram só id, início, paciente
 *    (id, nome), `procedimentoId` (vira o bit Consulta/Procedimento), o id
 *    do status (vira "cancelado") e o id do SETOR (R5, só para conferir o
 *    filtro, em memória). Descrição, nome do setor, profissional,
 *    confirmação, chegada, versão: descartados pelo Zod, nunca chegam aqui;
 *  - **só o setor escolhido (R5, SG-7):** a leitura pede `SetorId` (nunca
 *    `Setor`, que é texto; nunca `IncluirContato`), e CADA item que volta é
 *    conferido. Um só de outro setor prova que o filtro não foi aplicado: a
 *    rodada inteira aborta, nada é gravado. Sem setor escolhido, não lê;
 *  - **falha fechada (R3):** antes de abrir a chave, a rodada pergunta ao
 *    banco se a conta ainda é admissível nesta clínica
 *    (`conta_do_medx_admissivel()`), e espera a vez da conta
 *    (`RitmoDaContaDoMedx`, SG R-1);
 *  - **foi para outra clínica (NG-7 a):** a confirmação por id que acha o
 *    agendamento noutro setor não o devolve à lista: ele sai do fluxo desta
 *    clínica (`foramParaOutraClinica`), sem Recontatar;
 *  - **posse (NG-7-v2):** cada lido leva a chave da posse, HMAC da conta e do
 *    id cru, sem a clínica; quem a toma é a conciliação, antes do cartão;
 *  - **janelas (B.1):** `[hoje, +31)` e `[+31, +60)`, bordas no fuso da
 *    clínica, enviadas no relógio do MedX (`-03:00`); dedupe por id;
 *  - **tudo ou nada (B.2):** qualquer página ruim lança; a trava de leitura
 *    vazia roda POR JANELA, sobre o resultado da confirmação por id;
 *  - **sumiu só depois de confirmar por id (B.4):** cada compromisso futuro
 *    que não veio na lista é pedido pelo id (`GET /agenda/agendamentos/{id}`):
 *    achou → volta para a lista (remarcado ou cancelado); 404 → sumiu de
 *    verdade; erro → não decide (`naoDecididos`), fica para o próximo ciclo;
 *  - **ids opacos (B.0, B.5):** o id do agendamento e o do paciente viram
 *    HMAC antes de tocar o banco; o do agendamento vai também SELADO, só para
 *    a confirmação por id;
 *  - **contato só sem vínculo (B.0):** `/contatos/{id}` só para paciente sem
 *    vínculo pelo id do MedX, num compromisso que vai virar cartão, até 150 por
 *    ciclo; o resto espera o próximo.
 *
 * NADA daqui vai para log além de contagens e códigos do catálogo.
 */

const DIAS_DA_PRIMEIRA_JANELA = 31
// 150 (era 50): com o ritmo de 1 s por chamada, uma rodada cabe em ~3 minutos,
// e a agenda real do Dr. Alyson (825 consultas, ~560 pacientes sem vínculo)
// enche em ~4 rodadas, não em 12 (02/12/2026). A mais próxima vem primeiro.
export const MAXIMO_DE_CONTATOS_POR_CICLO = 150
export const MAXIMO_DE_CONFIRMACOES_POR_CICLO = 100
const PROVEDOR = 'medx'

const Referencia = z.object({ id: z.number().int() })

// Do setor, SÓ o id (R5, LG-2): o nome é descartado pelo `strip` do Zod e
// nunca passa daqui. O profissional nem é declarado — sai inteiro.
const Agendamento = z.object({
  id: z.number().int(),
  inicio: z.string().max(40),
  paciente: z.object({ id: z.number().int(), nome: z.string().max(1000).nullable().optional() }).nullable().optional(),
  procedimentoId: z.number().int().nullable().optional(),
  status: Referencia.nullable().optional(),
  setor: Referencia.nullable().optional(),
})
const PaginaDeAgendamentos = z.object({ items: z.array(Agendamento), page: Pagina })

// A lista branca da confirmação por id ganha o id do setor (NG-7 a): é por ele
// que "foi para outra clínica do MedX" se distingue de "remarcou".
const AgendamentoPorId = z.object({
  inicio: z.string().max(40),
  status: Referencia.nullable().optional(),
  setor: Referencia.nullable().optional(),
})

const Contato = z.object({
  dados: z
    .object({
      celular: z.string().max(50).nullable().optional(),
      telefoneResidencial: z.string().max(50).nullable().optional(),
    })
    .nullable()
    .optional(),
})

type Lido = {
  id: string
  inicio: Date
  cancelado: boolean
  paciente: { id: string; nome: string } | null
  procedimento: boolean
}

type Conhecido = { uid_externo: string; inicio: Date; referencia_cifrada: Buffer | null; fora: boolean }

/** O que a rodada precisa saber da integração, lido como `fir_integracoes`. */
type Guardado = {
  segredo_cifrado: Buffer | null
  segredo_versao: number | null
  impressao_da_chave: string | null
  status_de_cancelado: number[]
  conta_do_medx_id: string | null
  escolha_id: string | null
  setor_id: string | null
  admissivel: boolean | null
  motivo: string | null
}

/** A escolha da rodada (R5): em memória; ao banco vai só o `escolha_id`, nunca o setor. */
type Filtro = { readonly conta: string; readonly escolhaId: string; readonly setor: string }

export class AgendaDoMedx implements AgendaProvider {
  constructor(
    private readonly banco: BancoService,
    private readonly abertura: AberturaDeIntegracoes,
    private readonly leitor: LeitorDoMedx,
    private readonly impressoes: ImpressoesDeIntegracoes,
    private readonly ritmo: RitmoDaContaDoMedx = new RitmoDaContaDoMedx(),
  ) {}

  async ler(clinicaId: ClinicaId, _agenda: AgendaDaClinica, j: JanelaDaRodada): Promise<LeituraDaAgenda> {
    const ciclo: ContagensDoCiclo = { agendamentosLidos: 0, paginas: 0, chamadasDeContato: 0, confirmacoesPorId: 0 }

    const guardado = await this.banco.comoIntegracoes(clinicaId, async (c) => {
      // LG-4: o instantâneo de mais de 24 h sai no início de toda rodada.
      await c.query(`DELETE FROM catalogo_do_teste WHERE testado_em < now() - interval '24 hours'`)
      // R3, "Leitura falha fechada": a admissibilidade vem do BANCO, na mesma
      // leitura, antes de qualquer coisa abrir a chave.
      const r = await c.query<Guardado>(
        `SELECT i.segredo_cifrado, i.segredo_versao, i.impressao_da_chave, i.status_de_cancelado,
                i.conta_do_medx_id, i.escolha_id, i.setor_id::text AS setor_id, a.admissivel, a.motivo
           FROM integracoes_da_clinica i
           LEFT JOIN LATERAL conta_do_medx_admissivel() a ON true
          WHERE i.agenda_ligada AND i.verificacao = 'ok'`,
      )
      return r.rows[0]
    })
    // A conta entra no HMAC dos ids (R8) e o setor é o filtro (R5). A CHECK do
    // banco exige os dois para `agenda_ligada`; sem eles, aqui, a linha não
    // está ligada — e o leitor não lê sem filtro (SG-7.3, defesa em profundidade).
    const conta = guardado?.conta_do_medx_id ?? null
    if (
      !guardado?.segredo_cifrado ||
      guardado.segredo_versao === null ||
      guardado.impressao_da_chave === null ||
      conta === null ||
      guardado.escolha_id === null ||
      guardado.setor_id === null
    ) {
      throw new FalhaDaLeitura('A agenda do MedX não está ligada.', ciclo)
    }
    if (guardado.admissivel !== true) {
      console.warn(`[integracoes] ALERTA clínica ${clinicaId}: rodada da agenda abortada; a conta do MedX não é admissível`)
      throw new FalhaDaLeitura(
        guardado.motivo === 'outra_chave'
          ? MENSAGENS_DA_CONTA_DO_MEDX.pausada_pela_troca
          : MENSAGENS_DA_CONTA_DO_MEDX.nao_pode_usar,
        ciclo,
      )
    }
    // SG R-1: escalonada com as outras clínicas da mesma conta, e limitada por ela.
    if (!(await this.ritmo.vez(conta))) {
      console.warn(`[integracoes] clínica ${clinicaId}: rodada da agenda recusada pelo limite da conta do MedX`)
      throw new FalhaDaLeitura(MENSAGENS_DA_CONTA_DO_MEDX.limite_da_rodada, ciclo)
    }
    const filtro: Filtro = { conta, escolhaId: guardado.escolha_id, setor: guardado.setor_id }
    // O AAD leva a clínica do CONTEXTO, nunca a da linha (S-3).
    const chave = this.abertura.abrir(clinicaId, PROVEDOR, guardado.segredo_cifrado, guardado.segredo_versao)
    if (chave === null) {
      console.warn(`[integracoes] ALERTA clínica ${clinicaId}: a chave guardada não abriu`)
      throw new FalhaDaLeitura(MENSAGENS_DO_MEDX.chave_invalida, ciclo)
    }

    try {
      const s = await this.leitor.sessao(clinicaId, guardado.impressao_da_chave, chave)
      return await this.lerComSessao(clinicaId, filtro, s, j, new Set(guardado.status_de_cancelado), ciclo)
    } catch (e) {
      if (e instanceof FalhaDaLeitura) throw e
      const codigo = e instanceof ErroDoMedx ? e.codigo : 'contrato'
      if (codigo === 'recusada') {
        this.leitor.esquecer(clinicaId)
        console.warn(`[integracoes] ALERTA clínica ${clinicaId}: o MedX recusou a chave na leitura da agenda`)
      }
      // R10.1: o Operador vê a rodada abortada no painel (só o tipo).
      if (codigo === 'fora_do_filtro') await alertarOperadorAParte(this.banco, clinicaId, 'rodada_fora_do_filtro')
      if (!(e instanceof ErroDoMedx)) console.error('[integracoes] leitura da agenda:', e instanceof Error ? e.name : 'erro')
      throw new FalhaDaLeitura(MENSAGENS_DO_MEDX[codigo], ciclo)
    }
  }

  private async lerComSessao(
    clinicaId: ClinicaId,
    filtro: Filtro,
    s: Sessao,
    j: JanelaDaRodada,
    statusDeCancelado: ReadonlySet<number>,
    ciclo: ContagensDoCiclo,
  ): Promise<LeituraDaAgenda> {
    const { conta } = filtro
    const cancelado = (status: { id: number } | null | undefined): boolean =>
      status !== null && status !== undefined && statusDeCancelado.has(status.id)
    // O setor do item, como texto do id (o do banco vem de `bigint::text`).
    // Ausente ou nulo não é "do setor": não prova o filtro.
    const doSetor = (setor: { id: number } | null | undefined): boolean =>
      setor !== null && setor !== undefined && idDoMedx(setor.id) === filtro.setor
    let offsetsDiferentes = 0
    const instante = (texto: string): Date => {
      const t = instanteDoMedx(texto)
      if (t === null) throw new ErroDoMedx('contrato')
      if (t.offsetDiferente) offsetsDiferentes++
      return t.instante
    }

    // 1. As janelas, todas as páginas. Nada é decidido antes de tudo chegar.
    const meio = inicioDoDia(somarDias(j.hoje, DIAS_DA_PRIMEIRA_JANELA), j.fuso)
    const janelas = [
      { de: j.de, ate: meio < j.ate ? meio : j.ate },
      { de: meio, ate: j.ate },
    ].filter((w) => w.ate > w.de)
    const porId = new Map<string, Lido>()
    const naJanela = janelas.map(() => 0)
    for (const [n, w] of janelas.entries()) {
      await this.leitor.paginar(
        s,
        '/agenda/agendamentos/detalhes',
        // Só `SetorId`, inteiro (R5): nunca `Setor` (texto, casaria "Centro"
        // com "Centro 2") nem `IncluirContato`.
        { Inicio: relogioDoMedx(w.de), Fim: relogioDoMedx(w.ate), SetorId: filtro.setor, Limit: '100' },
        PaginaDeAgendamentos,
        (p) => {
          ciclo.paginas++
          // A conferência (SG-7): um item de fora do setor aborta a rodada
          // inteira, antes de qualquer item desta página ser aceito. O log
          // leva só a contagem (R10.1).
          const fora = p.items.filter((a) => !doSetor(a.setor)).length
          if (fora > 0) {
            console.warn(
              `[integracoes] ALERTA clínica ${clinicaId}: ${fora} agendamento(s) fora do setor escolhido; rodada da agenda abortada`,
            )
            throw new ErroDoMedx('fora_do_filtro')
          }
          for (const a of p.items) {
            const id = idDoMedx(a.id)
            const pacienteId = a.paciente === null || a.paciente === undefined ? null : idDoMedx(a.paciente.id)
            if (id === null || (a.paciente !== null && a.paciente !== undefined && pacienteId === null)) throw new ErroDoMedx('contrato')
            porId.set(id, {
              id,
              inicio: instante(a.inicio),
              cancelado: cancelado(a.status),
              paciente: pacienteId === null ? null : { id: pacienteId, nome: nomeSeguro(a.paciente?.nome) },
              procedimento: a.procedimentoId !== null && a.procedimentoId !== undefined,
            })
            naJanela[n]!++
          }
        },
      )
    }
    ciclo.agendamentosLidos = porId.size

    // 2. Ids opacos e o que o banco já sabe (uma leitura curta, sem rede no meio).
    const opacoDoAgendamento = new Map([...porId.keys()].map((id) => [this.opaco(clinicaId, conta, 'agendamento', id), id]))
    const opacoDoPaciente = new Map<string, string>()
    for (const l of porId.values()) {
      if (l.paciente !== null) opacoDoPaciente.set(l.paciente.id, this.opaco(clinicaId, conta, 'paciente', l.paciente.id))
    }
    const { conhecidos, vinculados } = await this.banco.naClinica(clinicaId, SISTEMA, async (c) => {
      // Fora do filtro (R5, NG-7) não é conhecido do ciclo: não é confirmado
      // por id nem conta como sumido. Se voltar na lista, a conciliação
      // decide pela posse.
      const k = await c.query<Conhecido>(
        `SELECT uid_externo, inicio, referencia_cifrada, fora_do_filtro_em IS NOT NULL AS fora
           FROM compromissos_externos
          WHERE provedor = 'medx'
            AND (uid_externo = ANY($1)
                 OR (removido_em IS NULL AND fora_do_filtro_em IS NULL AND inicio >= $2 AND inicio < $3))`,
        [[...opacoDoAgendamento.keys()], j.agora, j.ate],
      )
      const v = await c.query<{ id_externo_hmac: string }>(
        `SELECT id_externo_hmac FROM pacientes_externos WHERE provedor = 'medx' AND id_externo_hmac = ANY($1)`,
        [[...opacoDoPaciente.values()]],
      )
      return { conhecidos: k.rows, vinculados: new Set(v.rows.map((r) => r.id_externo_hmac)) }
    })
    const jaConhecido = new Set(conhecidos.map((k) => k.uid_externo))

    // 3. Sumiu só depois de confirmar por id (B.4).
    const sumidos = conhecidos.filter((k) => !opacoDoAgendamento.has(k.uid_externo) && !k.fora)
    const naoDecididos = new Set<string>()
    const foramParaOutraClinica = new Set<string>()
    const achados: Conhecido[] = []
    const inexistentes: Conhecido[] = []
    // O MedX pediu para esperar e o leitor já tentou de novo: a lista inteira já
    // chegou, então o que falta perguntar fica para o próximo ciclo, e esta
    // rodada grava o que tem. Derrubá-la refazia as mesmas chamadas a cada 15
    // minutos e caía sempre no mesmo ponto (02/12/2026).
    let limiteNaConfirmacao = false
    for (const k of sumidos) {
      const id = k.referencia_cifrada === null ? null : this.abertura.abrirReferencia(clinicaId, PROVEDOR, k.referencia_cifrada)
      if (id === null || limiteNaConfirmacao || ciclo.confirmacoesPorId >= MAXIMO_DE_CONFIRMACOES_POR_CICLO) {
        naoDecididos.add(k.uid_externo)
        continue
      }
      ciclo.confirmacoesPorId++
      try {
        const a = await this.leitor.obter(s, `/agenda/agendamentos/${encodeURIComponent(id)}`, AgendamentoPorId)
        const inicio = instante(a.inicio)
        if (a.setor === null || a.setor === undefined) {
          // Sem setor não dá para saber de quem ele é agora: não decide.
          naoDecididos.add(k.uid_externo)
          continue
        }
        achados.push(k) // existe: para a trava de leitura vazia, foi visto
        if (!doSetor(a.setor)) {
          // NG-7 a: está no setor de outra clínica. Sai do fluxo daqui; não é sumiço.
          foramParaOutraClinica.add(k.uid_externo)
          continue
        }
        // Achou no setor: volta para a lista, e a conciliação reagenda ou desmarca como "cancelado".
        porId.set(id, { id, inicio, cancelado: cancelado(a.status), paciente: null, procedimento: false })
        opacoDoAgendamento.set(k.uid_externo, id)
      } catch (e) {
        if (e instanceof ErroDoMedx && e.codigo === 'nao_encontrado') {
          inexistentes.push(k) // sumiu de verdade — se a trava abaixo deixar
          continue
        }
        // Chave recusada: a rodada inteira para. Limite: para de perguntar, não decide agora.
        if (e instanceof ErroDoMedx && e.codigo === 'recusada') throw e
        if (e instanceof ErroDoMedx && e.codigo === 'limite') limiteNaConfirmacao = true
        naoDecididos.add(k.uid_externo)
      }
    }

    // 4. A trava de leitura vazia, POR JANELA (B.2), sobre o resultado da
    // confirmação: a janela que veio vazia enquanto todos os seus conhecidos
    // "não existem" é MedX quebrado, não uma clínica que cancelou o mês. Uma
    // janela vazia porque a única consulta foi remarcada para fora dela (B.4,
    // +10 → +75) passa: a consulta foi ACHADA pelo id.
    const em = (w: { de: Date; ate: Date }) => (k: Conhecido) => k.inicio >= w.de && k.inicio < w.ate
    for (const [n, w] of janelas.entries()) {
      const vistos = naJanela[n]! + achados.filter(em(w)).length
      if (!podeConsiderarRemocoes(vistos, inexistentes.filter(em(w)).length)) {
        throw new FalhaDaLeitura(
          'O MedX respondeu uma agenda vazia num período que tinha consultas. Nada foi desmarcado.',
          ciclo,
        )
      }
    }

    // 5. Telefone só de paciente SEM vínculo, num compromisso que vai virar cartão (B.0).
    const telefones = new Map<string, string | null>()
    const adiados = new Set<string>()
    let tetoAvisado = false
    let limiteNoContato = false
    // A consulta mais próxima pede o telefone primeiro: com o teto, ou com o
    // MedX pedindo para esperar, o que fica para o próximo ciclo é o mais longe.
    const porData = [...opacoDoAgendamento].sort(
      ([, a], [, b]) => porId.get(a)!.inicio.getTime() - porId.get(b)!.inicio.getTime(),
    )
    for (const [uid, id] of porData) {
      const l = porId.get(id)!
      if (jaConhecido.has(uid) || l.paciente === null || l.cancelado || l.inicio < j.agora) continue
      const pid = l.paciente.id
      if (vinculados.has(opacoDoPaciente.get(pid)!) || telefones.has(pid)) continue
      if (limiteNoContato) {
        adiados.add(uid)
        continue
      }
      if (ciclo.chamadasDeContato >= MAXIMO_DE_CONTATOS_POR_CICLO) {
        adiados.add(uid)
        if (!tetoAvisado) console.warn(`[integracoes] ALERTA clínica ${clinicaId}: teto de contatos do ciclo atingido`)
        tetoAvisado = true
        continue
      }
      ciclo.chamadasDeContato++
      try {
        const ct = await this.leitor.obter(s, `/contatos/${encodeURIComponent(pid)}`, Contato)
        telefones.set(pid, telefoneSeguro(ct.dados?.celular) ?? telefoneSeguro(ct.dados?.telefoneResidencial))
      } catch (e) {
        if (e instanceof ErroDoMedx && e.codigo === 'nao_encontrado') {
          telefones.set(pid, null)
          continue
        }
        if (e instanceof ErroDoMedx && e.codigo === 'recusada') throw e
        if (e instanceof ErroDoMedx && e.codigo === 'limite') {
          // Mesmo caso da confirmação: os telefones que faltam ficam para o próximo ciclo.
          limiteNoContato = true
          console.warn(`[integracoes] clínica ${clinicaId}: o MedX pediu para esperar; o resto dos telefones fica para o próximo ciclo`)
        }
        adiados.add(uid)
      }
    }

    if (offsetsDiferentes > 0) {
      console.warn(`[integracoes] ALERTA clínica ${clinicaId}: ${offsetsDiferentes} horário(s) com offset diferente de -03:00`)
    }

    // 6. A lista para a conciliação comum.
    const lidos: CompromissoLido[] = []
    for (const [uid, id] of opacoDoAgendamento) {
      if (adiados.has(uid)) {
        naoDecididos.add(uid)
        continue
      }
      const l = porId.get(id)!
      lidos.push({
        chave: uid,
        inicio: l.inicio,
        diaInteiro: false,
        titulo: '',
        descricao: '',
        cancelado: l.cancelado,
        recorrente: false,
        paciente:
          l.paciente === null
            ? null
            : {
                nome: l.paciente.nome,
                telefone: telefones.get(l.paciente.id) ?? null,
                idOpaco: opacoDoPaciente.get(l.paciente.id) ?? this.opaco(clinicaId, conta, 'paciente', l.paciente.id),
              },
        tipo: l.procedimento ? 'Procedimento agendado' : 'Consulta agendada',
        referencia: this.abertura.selarReferencia(clinicaId, PROVEDOR, id),
        posse: this.impressoes.doAgendamento(PROVEDOR, conta, id),
      })
    }
    if (foramParaOutraClinica.size > 0) {
      console.warn(`[integracoes] clínica ${clinicaId}: ${foramParaOutraClinica.size} agendamento(s) foram para outro setor do MedX`)
    }
    return { lidos, naoDecididos, ciclo, escolhaId: filtro.escolhaId, foramParaOutraClinica }
  }

  private opaco(clinicaId: ClinicaId, conta: string, tipo: 'agendamento' | 'paciente', id: string): string {
    return this.abertura.idOpaco(clinicaId, PROVEDOR, conta, tipo, id)
  }
}
