import { Module } from '@nestjs/common'
import { provedorDeRelogio } from '../comum/relogio'
import { AgendaExternaController } from './agenda-externa.controller'
import { AgendaExternaService, PEDIDO_DE_SINCRONIZACAO, PedidoPelaFila } from './agenda-externa.service'
import { RevisaoDaAgendaController } from './revisao-da-agenda.controller'
import { RevisaoDaAgendaService } from './revisao-da-agenda.service'

@Module({
  controllers: [AgendaExternaController, RevisaoDaAgendaController],
  providers: [
    AgendaExternaService,
    RevisaoDaAgendaService,
    provedorDeRelogio,
    { provide: PEDIDO_DE_SINCRONIZACAO, useClass: PedidoPelaFila },
  ],
})
export class AgendaModule {}
