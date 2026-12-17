import type { BloqueioDeAutomacao, BloqueiosDeAutomacao } from '@fir/contracts'
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common'
import type { OperadorId } from '../banco/ator'
import { ipMascarado, type Bloqueio } from '../seguranca/detector-de-automacao'
import {
  bloqueiosDeAutomacao,
  liberarBloqueioDeAutomacao,
  liberarTodosOsBloqueiosDeAutomacao,
} from '../seguranca/automacao.guard'
import type { RequisicaoComPainel } from './contexto-do-painel'
import { PainelClinicasService } from './painel-clinicas.service'
import { PainelPessoasService } from './painel-pessoas.service'
import { SoOperador } from './so-operador.decorator'

/**
 * **Painel interno › Bloqueios** — o DESBLOQUEIO do detector de uso
 * automatizado (ADR 2026-12-17), tão fácil quanto o bloqueio: a lista do que
 * está valendo e um "Liberar" em cada linha, mais um "Liberar todos".
 *
 * `@SoOperador`, e em produção só abre do IP do escritório (allowlist do
 * Traefik casa `superadmin`). Cada liberação vai para o log da API com o
 * operador — a mesma trilha onde o bloqueio apareceu.
 */
@SoOperador()
@Controller('v1/superadmin/bloqueios')
export class PainelBloqueiosController {
  private readonly log = new Logger('Automacao')

  // `@Inject` explícito: o esbuild não emite `design:paramtypes`.
  constructor(
    @Inject(PainelClinicasService) private readonly clinicas: PainelClinicasService,
    @Inject(PainelPessoasService) private readonly pessoas: PainelPessoasService,
  ) {}

  @Get()
  async listar(@Req() req: RequisicaoComPainel): Promise<BloqueiosDeAutomacao> {
    const ator = this.operador(req)
    const nomes = new Map((await this.clinicas.listar()).map((c) => [c.id, c.nome]))
    const itens: BloqueioDeAutomacao[] = []
    for (const b of bloqueiosDeAutomacao()) {
      itens.push({
        id: b.id,
        tipo: b.tipo,
        clinica: nomes.get(b.clinicaId) ?? null,
        pessoa: b.tipo === 'pessoa' ? await this.nomeDaPessoa(b, ator) : null,
        ip: b.tipo === 'ip' ? ipMascarado(b.ip) : null,
        ate: new Date(b.ate).toISOString(),
      })
    }
    return { itens }
  }

  /** 204; 404 se o bloqueio já acabou ou já foi liberado. */
  @Post(':id/liberar')
  @HttpCode(HttpStatus.NO_CONTENT)
  liberar(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: RequisicaoComPainel,
  ): void {
    this.operador(req)
    const b = liberarBloqueioDeAutomacao(id)
    if (b === null) throw new NotFoundException('Este bloqueio já não está valendo.')
    const alvo =
      b.tipo === 'ip'
        ? `ip=${ipMascarado(b.ip)}`
        : `pessoa=${(b.pessoaId ?? 'suporte').slice(0, 8)}`
    this.log.log(
      `Bloqueio liberado pelo painel | tipo=${b.tipo} clinica=${b.clinicaId} ${alvo} ` +
        `operador=${req.painel!.operador.usuario}`,
    )
  }

  @Post('liberar-todos')
  @HttpCode(HttpStatus.OK)
  liberarTodos(@Req() req: RequisicaoComPainel): { liberados: number } {
    this.operador(req)
    const liberados = liberarTodosOsBloqueiosDeAutomacao()
    this.log.log(
      `Todos os bloqueios liberados pelo painel | liberados=${liberados} ` +
        `operador=${req.painel!.operador.usuario}`,
    )
    return { liberados }
  }

  private operador(req: RequisicaoComPainel): OperadorId {
    if (!req.painel) throw new NotFoundException()
    return req.painel.ator
  }

  /** O nome ajuda a decidir; sem ele (clínica desativada, pessoa excluída) a linha segue. */
  private async nomeDaPessoa(b: Bloqueio & { tipo: 'pessoa' }, ator: OperadorId) {
    if (b.pessoaId === null) return null
    try {
      const clinica = await this.clinicas.clinicaPorId(b.clinicaId)
      return (await this.pessoas.ficha(clinica, ator, b.pessoaId)).nome
    } catch {
      return null
    }
  }
}
