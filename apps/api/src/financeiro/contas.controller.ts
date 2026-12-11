import {
  type CategoriaDeDespesaNaLista,
  ConsultaDeContas,
  CriarCategoriaDeDespesa,
  EditarCategoriaDeDespesa,
  type ListaDeCategoriasDeDespesa,
  type ContaNaLista,
  DesfazerPagamentoDeConta,
  type ListaDeContas,
  PagarConta,
  type ResultadoDoPagamento,
  CriarConta,
  SalvarConta,
} from '@fir/contracts'
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common'
import { Exige } from '../autorizacao/autorizacao.guard'
import type { ContextoDaRequisicao, RequisicaoComContexto } from '../comum/contexto'
import { primeiroErro } from '../tarefas/tarefas.controller'
import { CategoriasDeDespesaService } from './categorias-de-despesa'
import { ContasService } from './contas.service'

/**
 * Contas a pagar.
 *
 * **`contas` e `contas.gerir` são dois ALCANCES, não dois níveis.** Com
 * `contas`, a pessoa vê e paga **as dela**; com `contas.gerir`, vê e paga
 * **todas**, e cadastra. O protótipo faz exatamente isso
 * (`if (!mePode('contas.gerir') && c.responsavelId !== me.id)`), e a diferença
 * importa: a conta do pró-labore não aparece para a recepção.
 *
 * `@Exige('contas')` na CLASSE; `@Exige('contas.gerir')` sobrescreve nas
 * ações que mudam o cadastro e no desfazer pagamento. `getAllAndOverride` no guard faz o do handler
 * vencer o da classe.
 */
@Controller('v1/contas')
@Exige('contas')
export class ContasController {
  // `@Inject` explícito: o esbuild não emite `design:paramtypes`.
  constructor(@Inject(ContasService) private readonly contas: ContasService) {}

  @Get()
  async listar(
    @Req() req: RequisicaoComContexto,
    @Query() consulta: unknown,
  ): Promise<ListaDeContas> {
    const dados = ConsultaDeContas.safeParse(consulta)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    // `{ itens, total? }`: o total vem só em `situacao=pagas`, somado no
    // serviço. O `valorPago` dentro dele é redigido pelo interceptor central.
    return this.contas.listar(ctxDe(req), dados.data)
  }

  @Post()
  @Exige('contas.gerir')
  @HttpCode(HttpStatus.CREATED)
  async criar(@Req() req: RequisicaoComContexto, @Body() corpo: unknown): Promise<ContaNaLista> {
    const dados = CriarConta.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    return this.contas.criar(ctxDe(req), dados.data)
  }

  @Patch(':id')
  @Exige('contas.gerir')
  async editar(
    @Req() req: RequisicaoComContexto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() corpo: unknown,
  ): Promise<ContaNaLista> {
    const dados = SalvarConta.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    return this.contas.editar(ctxDe(req), id, dados.data)
  }

  /** Soft delete. Conta PAGA é 409 — ver `contas.service.ts`. */
  @Delete(':id')
  @Exige('contas.gerir')
  @HttpCode(HttpStatus.NO_CONTENT)
  async excluir(
    @Req() req: RequisicaoComContexto,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.contas.excluir(ctxDe(req), id)
  }

  /**
   * Pagar exige só `contas` — mais ser o DONO da conta, o que o serviço
   * resolve pelo alcance (404 para a conta de outra pessoa).
   */
  @Post(':id/pagar')
  async pagar(
    @Req() req: RequisicaoComContexto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() corpo: unknown,
  ): Promise<ResultadoDoPagamento> {
    const dados = PagarConta.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    return this.contas.pagar(ctxDe(req), id, dados.data)
  }

  /**
   * Desfazer o Paguei exige `contas.gerir`: mexe no resultado do mês, e quem
   * paga só as suas contas não corrige o fechamento. 409 `CONFIRMACAO_NECESSARIA`
   * com `MES_ANTERIOR` quando o pagamento é de mês já virado — ver o serviço.
   */
  @Post(':id/desfazer-pagamento')
  @Exige('contas.gerir')
  async desfazerPagamento(
    @Req() req: RequisicaoComContexto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() corpo: unknown,
  ): Promise<ContaNaLista> {
    const dados = DesfazerPagamentoDeConta.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    return this.contas.desfazerPagamento(ctxDe(req), id, dados.data)
  }
}

/**
 * O contexto do serviço, com o ALCANCE já resolvido por `temPerm`.
 *
 * `c.pode('contas.gerir')` é a mesma função do servidor e da tela, e a
 * dependência entre chaves vive na tabela `PERMS` — nenhum `if` aqui a
 * reimplementa.
 */
function ctxDe(req: RequisicaoComContexto): {
  clinicaId: ContextoDaRequisicao['clinicaId']
  ator: ContextoDaRequisicao['ator']
  fuso: string
  gerir: boolean
} {
  // `!` seguro: `SessaoGuard` é global e esta rota não é `@Publico()`.
  const c = req.contexto!
  return {
    clinicaId: c.clinicaId,
    ator: c.ator,
    fuso: c.clinicaFuso,
    gerir: c.pode('contas.gerir'),
  }
}

/**
 * As categorias de despesa (pedido da diretoria, 11/12/2026; ADR 2026-12-11).
 * Ler é `contas` (quem cadastra ou filtra precisa da lista); incluir e
 * (des)ativar é `contas.gerir` — a administradora e o Financeiro, nunca a
 * recepção —, como as categorias de entrada.
 */
@Controller('v1/categorias-de-despesa')
@Exige('contas')
export class CategoriasDeDespesaController {
  // `@Inject` explícito: o esbuild não emite `design:paramtypes`.
  constructor(
    @Inject(CategoriasDeDespesaService) private readonly categorias: CategoriasDeDespesaService,
  ) {}

  @Get()
  async listar(@Req() req: RequisicaoComContexto): Promise<ListaDeCategoriasDeDespesa> {
    const c = req.contexto as ContextoDaRequisicao
    return { itens: await this.categorias.listar({ clinicaId: c.clinicaId, ator: c.ator }) }
  }

  @Post()
  @Exige('contas.gerir')
  @HttpCode(HttpStatus.CREATED)
  async criar(
    @Req() req: RequisicaoComContexto,
    @Body() corpo: unknown,
  ): Promise<CategoriaDeDespesaNaLista> {
    const dados = CriarCategoriaDeDespesa.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    const c = req.contexto as ContextoDaRequisicao
    return this.categorias.criar({ clinicaId: c.clinicaId, ator: c.ator }, dados.data)
  }

  @Patch(':id')
  @Exige('contas.gerir')
  async editar(
    @Req() req: RequisicaoComContexto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() corpo: unknown,
  ): Promise<CategoriaDeDespesaNaLista> {
    const dados = EditarCategoriaDeDespesa.safeParse(corpo)
    if (!dados.success) throw new BadRequestException(primeiroErro(dados.error))
    const c = req.contexto as ContextoDaRequisicao
    return this.categorias.editar({ clinicaId: c.clinicaId, ator: c.ator }, id, dados.data)
  }
}
