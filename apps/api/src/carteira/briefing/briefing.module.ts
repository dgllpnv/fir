import { Module } from '@nestjs/common'
import { provedorDeRelogio } from '../../comum/relogio'
import { BriefingCarteiraController } from './briefing.controller'
import { BriefingService } from './briefing.service'

/** O briefing gravado do `Cliente Firmare` e o Mapa de Maturidade. */
@Module({
  controllers: [BriefingCarteiraController],
  providers: [BriefingService, provedorDeRelogio],
})
export class CarteiraBriefingModule {}
