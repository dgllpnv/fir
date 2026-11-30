import {
  type BriefingSaida,
  type BriefingSalvoSaida,
  type BriefingsDoClienteSaida,
  IniciarBriefingEntrada,
  SalvarBriefingEntrada,
  Uuid,
} from '@fir/contracts'
import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Inject, Param, Patch, Post, Req } from '@nestjs/common'
import type { RequisicaoComCarteira } from '../contexto-da-carteira'
import { SoUsuarioDeGestao } from '../so-usuario-de-gestao.decorator'
import {
  BriefingConcluido,
  BriefingInvalido,
  BriefingNaoEncontrado,
  BriefingService,
  ReaplicacaoSemBase,
} from './briefing.service'

const recusa = (status: HttpStatus, codigo: string, message: string): HttpException =>
  new HttpException({ statusCode: status, codigo, message }, status)

const FORMATO = 'Não foi possível salvar: uma resposta veio num formato inesperado.'

type Esquema<T> = { safeParse(corpo: unknown): { success: true; data: T } | { success: false } }

/** Valida na borda. O erro não ecoa o que veio: resposta de briefing é dado pessoal. */
function validar<T>(schema: Esquema<T>, corpo: unknown): T {
  const r = schema.safeParse(corpo ?? {})
  if (r.success) return r.data
  throw recusa(HttpStatus.BAD_REQUEST, 'ENTRADA_INVALIDA', FORMATO)
}

function id(bruto: string): string {
  if (!Uuid.safeParse(bruto).success) throw recusa(HttpStatus.NOT_FOUND, 'NAO_ENCONTRADO', 'Não encontrado.')
  return bruto
}

async function traduzir<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f()
  } catch (e) {
    if (e instanceof BriefingNaoEncontrado) throw recusa(HttpStatus.NOT_FOUND, 'NAO_ENCONTRADO', 'Não encontrado.')
    if (e instanceof BriefingConcluido) {
      throw recusa(HttpStatus.CONFLICT, 'BRIEFING_CONCLUIDO', 'Este briefing está concluído. Reabra para alterar as respostas.')
    }
    if (e instanceof BriefingInvalido) throw recusa(HttpStatus.BAD_REQUEST, 'ENTRADA_INVALIDA', FORMATO)
    if (e instanceof ReaplicacaoSemBase) {
      throw recusa(
        HttpStatus.CONFLICT,
        'REAPLICACAO_SEM_BASE',
        'O mapa só é reaplicado a partir do briefing inicial do programa Gestão.',
      )
    }
    throw e
  }
}

/**
 * **O briefing gravado e o Mapa de Maturidade** (protótipo `vDiag`,
 * `vRelatorio`, `cDiagnostico`). `@SoUsuarioDeGestao()`: só a sessão da
 * carteira. A tela é `clientes` (`modulos-das-rotas.ts`).
 */
@SoUsuarioDeGestao()
@Controller('v1/carteira')
export class BriefingCarteiraController {
  constructor(@Inject(BriefingService) private readonly briefing: BriefingService) {}

  @Get('clientes/:id/briefings')
  listar(@Param('id') clienteId: string, @Req() req: RequisicaoComCarteira): Promise<BriefingsDoClienteSaida> {
    return traduzir(() => this.briefing.listar(req.carteira!.usuarioDeGestao, id(clienteId)))
  }

  @Post('clientes/:id/briefings')
  @HttpCode(200)
  iniciar(@Param('id') clienteId: string, @Body() corpo: unknown, @Req() req: RequisicaoComCarteira): Promise<BriefingSaida> {
    const dados = validar(IniciarBriefingEntrada, corpo)
    return traduzir(() => this.briefing.iniciar(req.carteira!.usuarioDeGestao, id(clienteId), dados))
  }

  @Get('briefings/:id')
  ler(@Param('id') briefingId: string, @Req() req: RequisicaoComCarteira): Promise<BriefingSaida> {
    return traduzir(() => this.briefing.ler(req.carteira!.usuarioDeGestao, id(briefingId)))
  }

  @Patch('briefings/:id')
  salvar(@Param('id') briefingId: string, @Body() corpo: unknown, @Req() req: RequisicaoComCarteira): Promise<BriefingSalvoSaida> {
    const dados = validar(SalvarBriefingEntrada, corpo)
    return traduzir(() => this.briefing.salvar(req.carteira!.usuarioDeGestao, id(briefingId), dados))
  }

  @Post('briefings/:id/concluir')
  @HttpCode(200)
  concluir(@Param('id') briefingId: string, @Req() req: RequisicaoComCarteira): Promise<BriefingSaida> {
    return traduzir(() => this.briefing.mudarStatus(req.carteira!.usuarioDeGestao, id(briefingId), true))
  }

  @Post('briefings/:id/reabrir')
  @HttpCode(200)
  reabrir(@Param('id') briefingId: string, @Req() req: RequisicaoComCarteira): Promise<BriefingSaida> {
    return traduzir(() => this.briefing.mudarStatus(req.carteira!.usuarioDeGestao, id(briefingId), false))
  }

  @Post('briefings/:id/reaplicar')
  @HttpCode(200)
  reaplicar(@Param('id') briefingId: string, @Req() req: RequisicaoComCarteira): Promise<BriefingSaida> {
    return traduzir(() => this.briefing.reaplicar(req.carteira!.usuarioDeGestao, id(briefingId)))
  }
}
