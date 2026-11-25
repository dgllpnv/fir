import type {
  CartaoEmRevisaoDecidido,
  CartoesEmRevisaoDaAgenda,
  DecidirCartaoEmRevisao,
  DecidirForaDoFiltro,
  ForaDoFiltroDaAgenda,
  ForaDoFiltroDecidido,
} from '@fir/contracts'
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common'
import type pg from 'pg'
import { type Ator, exigePessoa, type PessoaId } from '../banco/ator'
import { BancoService } from '../banco/banco.service'
import type { ClinicaId } from '../banco/clinica-id'
import { declararMotivo, motivoDaAcao } from '../comum/motivo-de-suporte'
import { RELOGIO, type Relogio } from '../comum/relogio'
import { excluirNaTransacao } from '../tarefas/edicao.service'
import type { LeitorDaRequisicao } from '../tarefas/leitura'
import { liberarPosseDoQueSaiuDoFiltro, naPropostaDoFiltro, SAIU_DO_FILTRO } from './proposta-do-filtro'

/** Quem decide: o leitor da exclusão de sempre, e se pode estornar (`receber`). */
export type ContextoDaRevisao = {
  readonly clinicaId: ClinicaId
  readonly ator: Ator
  readonly leitor: LeitorDaRequisicao
  readonly podeReceber: boolean
}

type Decisao = 'excluir' | 'manter'

type LinhaDoCartao = {
  tarefa_id: string
  descricao: string
  paciente_nome: string | null
  dia: string
  hora: string | null
}

/**
 * O que a lista mostra de um cartão. Nunca o setor, a escolha, o id do MedX
 * nem a impressão — eles nem estão no SELECT. O nome do paciente é o mesmo que
 * o cartão já mostra no balcão.
 */
const COLUNAS_DO_CARTAO = `
  t.id AS tarefa_id, t.descricao, p.nome AS paciente_nome,
  t.prazo::text AS dia, left(t.hora::text, 5) AS hora`

const cartaoDe = (l: LinhaDoCartao) => ({
  tarefaId: l.tarefa_id,
  descricao: l.descricao,
  pacienteNome: l.paciente_nome,
  dia: l.dia,
  hora: l.hora,
})

const NAO_ESTA_EM_REVISAO = 'Este cartão não está em revisão.'
const NAO_SAIU_DO_FILTRO = 'Esta consulta não está entre as que saíram do filtro da agenda.'
const JA_DECIDIDO = 'Este cartão já foi decidido. A decisão não se troca por aqui.'

/**
 * A REVISÃO DA AGENDA DO MEDX NO BALCÃO (spec `medx-o-que-e-desta-clinica`
 * R5; ticket T6a):
 *
 *  - **cartões em revisão (LG-7):** os cartões abertos de uma escolha que o
 *    Operador marcou como errada. A clínica decide excluir ou manter;
 *  - **saíram do filtro (NG-7 b, D-L6):** as consultas futuras que saíram do
 *    filtro quando a clínica trocou de setor. A recepção decide manter sem
 *    agenda ou excluir.
 *
 * As duas listas podem conter o MESMO cartão (a escolha errada foi trocada,
 * então os compromissos dela saíram do filtro). Por isso a decisão é UMA, em
 * `decidir`: excluir ou manter um cartão resolve as duas listas, e libera a
 * posse do agendamento como a rodada da agenda libera (`proposta-do-filtro`).
 *
 * Nada aqui apaga linha nem recria cartão (regra 27): excluir é o soft delete
 * de sempre, e o vínculo `compromissos_externos` fica, que é o que impede a
 * próxima leitura de recriar o cartão.
 */
@Injectable()
export class RevisaoDaAgendaService {
  constructor(
    @Inject(BancoService) private readonly banco: BancoService,
    @Inject(RELOGIO) private readonly relogio: Relogio,
  ) {}

  async cartoesEmRevisao(ctx: ContextoDaRevisao): Promise<CartoesEmRevisaoDaAgenda> {
    return this.banco.naClinica(ctx.clinicaId, ctx.ator, async (c) => {
      // `r.clinica_id = $1`: a segunda camada, além da RLS forçada.
      const r = await c.query<LinhaDoCartao & { entrou_em: Date }>(
        `SELECT ${COLUNAS_DO_CARTAO}, r.entrou_em
           FROM cartoes_em_revisao_do_medx r
           JOIN tarefas t ON t.id = r.tarefa_id AND t.clinica_id = r.clinica_id
           LEFT JOIN pacientes p ON p.id = t.paciente_id
          WHERE r.clinica_id = $1 AND r.decisao IS NULL
            AND t.excluida_em IS NULL AND t.status = 'aberta'
          ORDER BY r.entrou_em, t.id`,
        [ctx.clinicaId],
      )
      return { cartoes: r.rows.map((l) => ({ ...cartaoDe(l), entrouEm: l.entrou_em.toISOString() })) }
    })
  }

  async foraDoFiltro(ctx: ContextoDaRevisao): Promise<ForaDoFiltroDaAgenda> {
    return this.banco.naClinica(ctx.clinicaId, ctx.ator, async (c) => {
      const r = await c.query<LinhaDoCartao & { inicio: Date }>(
        `SELECT ${COLUNAS_DO_CARTAO}, ce.inicio
           FROM compromissos_externos ce
           JOIN tarefas t ON t.id = ce.tarefa_id AND t.clinica_id = ce.clinica_id
           LEFT JOIN pacientes p ON p.id = t.paciente_id
          WHERE ce.clinica_id = $1 AND ${SAIU_DO_FILTRO} AND ${naPropostaDoFiltro('$2')}
          ORDER BY ce.inicio, t.id`,
        [ctx.clinicaId, this.relogio.agora()],
      )
      return { consultas: r.rows.map((l) => ({ ...cartaoDe(l), inicio: l.inicio.toISOString() })) }
    })
  }

  async decidirCartaoEmRevisao(
    ctx: ContextoDaRevisao,
    tarefaId: string,
    dados: DecidirCartaoEmRevisao,
  ): Promise<CartaoEmRevisaoDecidido> {
    // Antes da transação: sem motivo (Suporte) é 400, e sem pessoa que assine
    // a decisão (`decidida_por`) é 403 — nada é lido nem tocado.
    const motivo = motivoDaAcao(ctx.ator, dados.motivo)
    const pessoa = exigePessoa(ctx.ator)
    return this.banco.naClinica(ctx.clinicaId, ctx.ator, async (c) => {
      await declararMotivo(c, motivo)
      await travarAgenda(c)
      const r = await c.query<{ decisao: Decisao | null; decidida_em: Date | null }>(
        `SELECT decisao, decidida_em FROM cartoes_em_revisao_do_medx
          WHERE clinica_id = $1 AND tarefa_id = $2 FOR UPDATE`,
        [ctx.clinicaId, tarefaId],
      )
      const linha = r.rows[0]
      if (linha === undefined) throw new NotFoundException(NAO_ESTA_EM_REVISAO)
      if (linha.decisao !== null) {
        // Reentrante: a mesma decisão de novo devolve a que vale.
        if (linha.decisao !== dados.decisao) throw new ConflictException(JA_DECIDIDO)
        return { tarefaId, decisao: linha.decisao, decididaEm: linha.decidida_em!.toISOString() }
      }
      if (!(await cartaoAberto(c, tarefaId))) throw new NotFoundException(NAO_ESTA_EM_REVISAO)
      const decididaEm = await this.decidir(c, ctx, pessoa, tarefaId, dados.decisao)
      return { tarefaId, decisao: dados.decisao, decididaEm: decididaEm.toISOString() }
    })
  }

  async decidirForaDoFiltro(
    ctx: ContextoDaRevisao,
    tarefaId: string,
    dados: DecidirForaDoFiltro,
  ): Promise<ForaDoFiltroDecidido> {
    const motivo = motivoDaAcao(ctx.ator, dados.motivo)
    const pessoa = exigePessoa(ctx.ator)
    return this.banco.naClinica(ctx.clinicaId, ctx.ator, async (c) => {
      await declararMotivo(c, motivo)
      await travarAgenda(c)
      const r = await c.query<{ na_proposta: boolean; mantido: boolean; excluida: boolean }>(
        `SELECT ${naPropostaDoFiltro('$3')} AS na_proposta,
                ce.mantido_sem_agenda_em IS NOT NULL AS mantido,
                t.excluida_em IS NOT NULL AS excluida
           FROM compromissos_externos ce
           JOIN tarefas t ON t.id = ce.tarefa_id AND t.clinica_id = ce.clinica_id
          WHERE ce.clinica_id = $1 AND ce.tarefa_id = $2 AND ${SAIU_DO_FILTRO}`,
        [ctx.clinicaId, tarefaId, this.relogio.agora()],
      )
      const linha = r.rows[0]
      if (linha === undefined) throw new NotFoundException(NAO_SAIU_DO_FILTRO)
      if (!linha.na_proposta) {
        // Reentrante: repetir a decisão que já vale não é erro.
        if ((dados.decisao === 'manter' && linha.mantido) || (dados.decisao === 'excluir' && linha.excluida)) {
          return { tarefaId, decisao: dados.decisao }
        }
        throw new NotFoundException(NAO_SAIU_DO_FILTRO)
      }
      await this.decidir(c, ctx, pessoa, tarefaId, dados.decisao)
      return { tarefaId, decisao: dados.decisao }
    })
  }

  /**
   * A decisão sobre UM cartão, nas duas listas, numa transação só:
   *
   *  - `excluir`: o caminho de sempre da exclusão (`excluirNaTransacao`): a
   *    mesma autorização (quem solicitou, ou `tarefas.equipe`), o estorno com
   *    `receber`, a recusa da sessão de programa. Se ele recusa, nada é gravado;
   *  - `manter`: o cartão não é tocado. Se a consulta está na proposta do
   *    filtro, ela fica "mantida sem agenda" (quem, quando);
   *  - a revisão (LG-7), se houver, grava a decisão;
   *  - a posse do agendamento é liberada pela mesma regra da rodada.
   */
  private async decidir(
    c: pg.PoolClient,
    ctx: ContextoDaRevisao,
    pessoa: PessoaId,
    tarefaId: string,
    decisao: Decisao,
  ): Promise<Date> {
    const agora = this.relogio.agora()
    if (decisao === 'excluir') {
      await excluirNaTransacao(c, ctx.clinicaId, ctx.leitor, tarefaId, false, ctx.podeReceber)
    } else {
      await c.query(
        `UPDATE compromissos_externos ce
            SET mantido_sem_agenda_em = $3, mantido_sem_agenda_por = $4
           FROM tarefas t
          WHERE t.id = ce.tarefa_id AND t.clinica_id = ce.clinica_id
            AND ce.clinica_id = $1 AND ce.tarefa_id = $2
            AND ${SAIU_DO_FILTRO} AND ${naPropostaDoFiltro('$3')}`,
        [ctx.clinicaId, tarefaId, agora, pessoa],
      )
    }
    await c.query(
      `UPDATE cartoes_em_revisao_do_medx SET decisao = $3, decidida_em = $4, decidida_por = $5
        WHERE clinica_id = $1 AND tarefa_id = $2 AND decisao IS NULL`,
      [ctx.clinicaId, tarefaId, decisao, agora, pessoa],
    )
    await liberarPosseDoQueSaiuDoFiltro(c, ctx.clinicaId, agora)
    return agora
  }
}

/**
 * A mesma trava da conciliação (`FOR UPDATE` na linha da agenda): uma rodada
 * em curso termina antes da decisão, ou a vê inteira. Sem ela, a rodada podia
 * contar a proposta com o cartão ainda aberto e a posse já liberada.
 */
async function travarAgenda(c: pg.PoolClient): Promise<void> {
  await c.query('SELECT 1 FROM agendas_externas FOR UPDATE')
}

async function cartaoAberto(c: pg.PoolClient, tarefaId: string): Promise<boolean> {
  const r = await c.query(
    `SELECT 1 FROM tarefas WHERE id = $1 AND excluida_em IS NULL AND status = 'aberta'`,
    [tarefaId],
  )
  return r.rowCount === 1
}
