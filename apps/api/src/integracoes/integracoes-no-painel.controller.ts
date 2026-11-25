import {
  type AlertaDoMedx,
  type AlertasDoMedx,
  AutorizacaoDoTitularEntrada,
  type CatalogoDoMedxNoPainel,
  ChaveDeIntegracaoEntrada,
  EscolhaDoMedxEntrada,
  type EscolhaDoMedxGravada,
  EscolhaErradaEntrada,
  type EscolhaMarcadaComoErrada,
  type EscolhasAnterioresDoMedx,
  type IntegracaoNoPainel,
  LigacoesDaIntegracaoEntrada,
  StatusDeCanceladoEntrada,
  TermoDeIntegracaoEntrada,
  Uuid,
} from '@fir/contracts'
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common'
import { clinicaIdDeFonteConfiavel } from '../banco/clinica-id'
import type { ContextoDoPainel, RequisicaoComPainel } from '../painel/contexto-do-painel'
import { ClinicaDesativada, ClinicaNaoExiste, PainelClinicasService } from '../painel/painel-clinicas.service'
import { SoOperador } from '../painel/so-operador.decorator'
import {
  AgendaPorIcalLigada,
  AlertaDesconhecido,
  ChaveDeOutraConta,
  ConflitoNaIntegracao,
  ContaDoMedxNaoPodeSerUsada,
  EscolhaAtiva,
  EscolhaDesconhecida,
  ForaDoInstantaneo,
  IntegracoesNoPainelService,
  SemAutorizacaoDoTitular,
  SemChave,
  SemConfirmacaoDoTitular,
  SemContaParaTrocar,
  SemEscolha,
  SemEscopoDeFinancas,
  SemResponsavelDaAgenda,
  SemTermo,
  SemTesteVerde,
  SemVerificacao,
  SetorJaEscolhido,
  TesteCedoDemais,
  UnidadeJaEscolhida,
} from './integracoes-no-painel.service'
import { MENSAGENS_DA_CONTA_DO_MEDX } from './medx/mensagens-da-conta'

/**
 * As integrações da clínica, pelo superadmin (spec `integracao-medx.md` A).
 * Só Operador (`@SoOperador`): a clínica não tem rota que leia nem grave a chave (A.10).
 */
@SoOperador()
@Controller('v1/superadmin/clinicas/:clinicaId/integracoes')
export class IntegracoesNoPainelController {
  constructor(
    @Inject(IntegracoesNoPainelService) private readonly integracoes: IntegracoesNoPainelService,
    @Inject(PainelClinicasService) private readonly clinicas: PainelClinicasService,
  ) {}

  @Get()
  async ler(@Param('clinicaId') clinicaId: string, @Req() req: RequisicaoComPainel): Promise<IntegracaoNoPainel> {
    return this.integracoes.ler(await this.clinica(clinicaId), painelDe(req).ator)
  }

  @Put('chave')
  async gravarChave(
    @Param('clinicaId') clinicaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    const dados = validar(ChaveDeIntegracaoEntrada, corpo, 'Confira a chave.')
    return traduzir(async () =>
      this.integracoes.gravarChave(await this.clinica(clinicaId), painelDe(req).ator, dados.chave),
    )
  }

  @Delete('chave')
  async removerChave(
    @Param('clinicaId') clinicaId: string,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    return this.integracoes.removerChave(await this.clinica(clinicaId), painelDe(req).ator)
  }

  @Put('termo')
  async registrarTermo(
    @Param('clinicaId') clinicaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    const dados = validar(TermoDeIntegracaoEntrada, corpo, 'Confira os dados do termo.')
    return this.integracoes.registrarTermo(await this.clinica(clinicaId), painelDe(req).ator, dados)
  }

  @Put('ligacoes')
  async ligar(
    @Param('clinicaId') clinicaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    const dados = validar(LigacoesDaIntegracaoEntrada, corpo, 'Confira o que ligar.')
    return traduzir(async () =>
      this.integracoes.ligar(await this.clinica(clinicaId), painelDe(req).ator, dados),
    )
  }

  @Put('status-de-cancelado')
  async definirStatusDeCancelado(
    @Param('clinicaId') clinicaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    const dados = validar(StatusDeCanceladoEntrada, corpo, 'Confira os códigos de status (0 a 12).')
    return traduzir(async () =>
      this.integracoes.definirStatusDeCancelado(await this.clinica(clinicaId), painelDe(req).ator, dados),
    )
  }

  @Post('testar')
  @HttpCode(HttpStatus.ACCEPTED)
  async testar(
    @Param('clinicaId') clinicaId: string,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    return traduzir(async () =>
      this.integracoes.pedirTeste(await this.clinica(clinicaId), painelDe(req).ator),
    )
  }

  /** O instantâneo do último teste verde, para "Qual clínica do MedX é esta?" (R9). */
  @Get('catalogo')
  async catalogo(@Param('clinicaId') clinicaId: string, @Req() req: RequisicaoComPainel): Promise<CatalogoDoMedxNoPainel> {
    return this.integracoes.catalogo(await this.clinica(clinicaId), painelDe(req).ator)
  }

  /** A unidade e o setor (R4, R5, R7). */
  @Put('escolha')
  async escolher(
    @Param('clinicaId') clinicaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<EscolhaDoMedxGravada> {
    const dados = validar(EscolhaDoMedxEntrada, corpo, 'Confira a escolha.')
    return traduzir(async () => this.integracoes.escolher(await this.clinica(clinicaId), painelDe(req).ator, dados))
  }

  /** A autorização do titular da conta do MedX (R7). */
  @Put('autorizacao')
  async autorizar(
    @Param('clinicaId') clinicaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    const dados = validar(AutorizacaoDoTitularEntrada, corpo, 'Confira os dados da autorização do titular.')
    return traduzir(async () => this.integracoes.autorizar(await this.clinica(clinicaId), painelDe(req).ator, dados))
  }

  /** "Trocar a chave da conta" (R1): a conta e a escolha ficam; as outras clínicas pausam até o teste verde. */
  @Put('chave-da-conta')
  async trocarChaveDaConta(
    @Param('clinicaId') clinicaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<IntegracaoNoPainel> {
    const dados = validar(ChaveDeIntegracaoEntrada, corpo, 'Confira a chave.')
    return traduzir(async () =>
      this.integracoes.trocarChaveDaConta(await this.clinica(clinicaId), painelDe(req).ator, dados.chave),
    )
  }

  /** "Marcar escolha como errada" (LG-7): só uma escolha inativa desta clínica. */
  @Put('escolhas/:escolhaId/errada')
  async marcarEscolhaComoErrada(
    @Param('clinicaId') clinicaId: string,
    @Param('escolhaId') escolhaId: string,
    @Body() corpo: unknown,
    @Req() req: RequisicaoComPainel,
  ): Promise<EscolhaMarcadaComoErrada> {
    const id = Uuid.safeParse(escolhaId)
    if (!id.success) throw new NotFoundException('Escolha não encontrada nesta clínica.')
    const dados = validar(EscolhaErradaEntrada, corpo, 'Diga por que a escolha estava errada.')
    return traduzir(async () =>
      this.integracoes.marcarEscolhaComoErrada(await this.clinica(clinicaId), painelDe(req).ator, id.data, dados.motivo),
    )
  }

  /** As escolhas anteriores desta clínica, para "Marcar escolha como errada" (LG-7). */
  @Get('escolhas-anteriores')
  async escolhasAnteriores(
    @Param('clinicaId') clinicaId: string,
    @Req() req: RequisicaoComPainel,
  ): Promise<EscolhasAnterioresDoMedx> {
    return this.integracoes.escolhasAnteriores(await this.clinica(clinicaId), painelDe(req).ator)
  }

  /** Os alertas ao Operador desta clínica (R10.1). */
  @Get('alertas')
  async alertas(@Param('clinicaId') clinicaId: string, @Req() req: RequisicaoComPainel): Promise<AlertasDoMedx> {
    return this.integracoes.alertas(await this.clinica(clinicaId), painelDe(req).ator)
  }

  /** "Visto" (R10.1). Sem corpo; reentrante. */
  @Put('alertas/:alertaId/visto')
  async marcarAlertaVisto(
    @Param('clinicaId') clinicaId: string,
    @Param('alertaId') alertaId: string,
    @Req() req: RequisicaoComPainel,
  ): Promise<AlertaDoMedx> {
    const id = Uuid.safeParse(alertaId)
    if (!id.success) throw new NotFoundException('Alerta não encontrado nesta clínica.')
    return traduzir(async () =>
      this.integracoes.marcarAlertaVisto(await this.clinica(clinicaId), painelDe(req).ator, id.data),
    )
  }

  private async clinica(bruto: string) {
    const id = Uuid.safeParse(bruto)
    if (!id.success) throw new NotFoundException()
    try {
      return clinicaIdDeFonteConfiavel((await this.clinicas.clinicaPorId(id.data)).id)
    } catch (e) {
      if (e instanceof ClinicaNaoExiste) throw new NotFoundException('Clínica não encontrada.')
      if (e instanceof ClinicaDesativada) throw new ConflictException('Esta clínica está desativada.')
      throw e
    }
  }
}

type Esquema<T> = {
  safeParse(x: unknown): { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } }
}

function validar<T>(schema: Esquema<T>, corpo: unknown, padrao: string): T {
  const r = schema.safeParse(corpo)
  if (!r.success) throw new BadRequestException(r.error.issues[0]?.message ?? padrao)
  return r.data
}

async function traduzir<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof SemEscolha) {
      throw new ConflictException('Escolha qual clínica do MedX é esta antes de ligar.')
    }
    if (e instanceof SemAutorizacaoDoTitular) {
      throw new ConflictException('Registre a autorização do titular da conta do MedX antes de ligar.')
    }
    if (e instanceof ContaDoMedxNaoPodeSerUsada) {
      throw new ConflictException('Esta conta do MedX não pode ser usada nesta clínica.')
    }
    if (e instanceof SemTesteVerde) {
      throw new ConflictException(
        e.para === 'escolher'
          ? 'Use Testar conexão e espere o resultado verde antes de escolher a clínica do MedX.'
          : 'Use Testar conexão e espere o resultado verde antes de registrar a autorização do titular.',
      )
    }
    if (e instanceof ForaDoInstantaneo) {
      // R4: mensagem FIXA, a mesma para unidade e setor, de outra conta ou de teste vencido.
      throw new UnprocessableEntityException('Esta escolha não está no último teste de conexão. Use Testar conexão e escolha da lista.')
    }
    if (e instanceof SemConfirmacaoDoTitular) {
      throw new ConflictException(
        'Registre a confirmação do titular (quem confirmou e em que dia) para trocar a clínica do MedX ou o setor.',
      )
    }
    if (e instanceof UnidadeJaEscolhida) throw new ConflictException('Esta clínica do MedX já é de outra clínica.')
    if (e instanceof SetorJaEscolhido) throw new ConflictException('Este setor da agenda já é de outra clínica.')
    if (e instanceof ConflitoNaIntegracao) {
      throw new ConflictException('A integração mudou enquanto você gravava. Abra de novo e confira.')
    }
    if (e instanceof SemContaParaTrocar) {
      throw new ConflictException('Esta clínica ainda não tem conta do MedX. Cole a chave e use Testar conexão.')
    }
    if (e instanceof ChaveDeOutraConta) throw new ConflictException(MENSAGENS_DA_CONTA_DO_MEDX.outra_conta)
    if (e instanceof EscolhaAtiva) {
      throw new ConflictException('Esta é a escolha ativa. Troque a escolha antes de marcar a anterior como errada.')
    }
    if (e instanceof EscolhaDesconhecida) throw new NotFoundException('Escolha não encontrada nesta clínica.')
    if (e instanceof AlertaDesconhecido) throw new NotFoundException('Alerta não encontrado nesta clínica.')
    if (e instanceof SemChave) throw new ConflictException('Cole a chave do MedX antes.')
    if (e instanceof SemTermo) {
      throw new ConflictException('Registre o termo de autorização da clínica antes de ligar.')
    }
    if (e instanceof SemVerificacao) {
      throw new ConflictException('Use Testar conexão e espere o resultado verde antes de ligar.')
    }
    if (e instanceof SemEscopoDeFinancas) {
      throw new ConflictException('O usuário do MedX não tem a permissão de finanças. O faturamento não liga.')
    }
    if (e instanceof AgendaPorIcalLigada) {
      throw new ConflictException(
        'A clínica lê a agenda pelo link iCal. Desligue o link em Configurações → Agenda do sistema antes de ligar o MedX.',
      )
    }
    if (e instanceof SemResponsavelDaAgenda) {
      throw new ConflictException('A clínica não tem administrador ativo para receber os cartões da agenda.')
    }
    if (e instanceof TesteCedoDemais) {
      throw new HttpException(
        `Espere ${e.esperaEmSegundos} s para testar de novo.`,
        HttpStatus.TOO_MANY_REQUESTS,
      )
    }
    throw e
  }
}

const painelDe = (req: RequisicaoComPainel): ContextoDoPainel => {
  if (!req.painel) throw new NotFoundException()
  return req.painel
}
