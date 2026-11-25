import {
  type CartaoEmRevisaoDecidido,
  type CartoesEmRevisaoDaAgenda,
  DecidirCartaoEmRevisao,
  DecidirForaDoFiltro,
  type ForaDoFiltroDaAgenda,
  type ForaDoFiltroDecidido,
} from '@fir/contracts'
import { BadRequestException, Body, Controller, Get, Inject, Param, ParseUUIDPipe, Put, Req } from '@nestjs/common'
import { Exige } from '../autorizacao/autorizacao.guard'
import type { ContextoDaRequisicao, RequisicaoComContexto } from '../comum/contexto'
import { primeiroErro } from '../comum/primeiro-erro'
import { leitorDe } from '../tarefas/leitura'
import { type ContextoDaRevisao, RevisaoDaAgendaService } from './revisao-da-agenda.service'

/**
 * A revisão da agenda do MedX no balcão (spec `medx-o-que-e-desta-clinica`
 * R5, LG-7 e NG-7 b; ticket T6a).
 *
 * `jornada`, e não `config` (T6c): o spec diz "a recepção recebe a proposta",
 * e o perfil Recepção (`pf_rec`) tem `jornada` — é a chave de quem conduz os
 * cartões da jornada no balcão — e não `config`, que é de quem administra a
 * clínica. Excluir passa ALÉM disso pela autorização de sempre da exclusão
 * (quem solicitou, ou `tarefas.equipe`; `receber` se houver pagamento), então
 * a chave mais larga não abre nenhuma exclusão que já não estivesse aberta.
 *
 * Sem `@DadoSensivel`, pela mesma razão de `GET /v1/tarefas`: a lista mostra o
 * que o cartão já mostra no balcão (nome, dia, hora), sem dose nem
 * procedimento por paciente. Nenhum campo monetário: a redação não tem o que
 * apagar.
 */
@Controller('v1/agenda-externa')
@Exige('jornada')
export class RevisaoDaAgendaController {
  // `@Inject` explícito: o esbuild não emite `design:paramtypes`.
  constructor(@Inject(RevisaoDaAgendaService) private readonly revisao: RevisaoDaAgendaService) {}

  @Get('cartoes-em-revisao')
  async cartoesEmRevisao(@Req() req: RequisicaoComContexto): Promise<CartoesEmRevisaoDaAgenda> {
    return this.revisao.cartoesEmRevisao(contextoDe(req))
  }

  @Put('cartoes-em-revisao/:tarefaId')
  async decidirCartaoEmRevisao(
    @Req() req: RequisicaoComContexto,
    @Param('tarefaId', new ParseUUIDPipe()) tarefaId: string,
    @Body() corpo: unknown,
  ): Promise<CartaoEmRevisaoDecidido> {
    const dados = DecidirCartaoEmRevisao.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    return this.revisao.decidirCartaoEmRevisao(contextoDe(req), tarefaId, dados.data)
  }

  @Get('fora-do-filtro')
  async foraDoFiltro(@Req() req: RequisicaoComContexto): Promise<ForaDoFiltroDaAgenda> {
    return this.revisao.foraDoFiltro(contextoDe(req))
  }

  @Put('fora-do-filtro/:tarefaId')
  async decidirForaDoFiltro(
    @Req() req: RequisicaoComContexto,
    @Param('tarefaId', new ParseUUIDPipe()) tarefaId: string,
    @Body() corpo: unknown,
  ): Promise<ForaDoFiltroDecidido> {
    const dados = DecidirForaDoFiltro.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    return this.revisao.decidirForaDoFiltro(contextoDe(req), tarefaId, dados.data)
  }
}

function contextoDe(req: RequisicaoComContexto): ContextoDaRevisao {
  // `!` seguro: `SessaoGuard` é global e estas rotas não são `@Publico()`.
  const c: ContextoDaRequisicao = req.contexto!
  return { clinicaId: c.clinicaId, ator: c.ator, leitor: leitorDe(c), podeReceber: c.pode('receber') }
}
