import { Module } from '@nestjs/common'
import { AcessoPorEmailModule } from '../acesso/acesso-por-email.module'
import { provedorDeRelogio } from '../comum/relogio'
import { AcessoService } from './acesso.service'
import { EquipeController } from './equipe.controller'
import { EquipeService } from './equipe.service'
import { GruposDaEquipeController } from './grupos-da-equipe.controller'
import { GruposDaEquipeService } from './grupos-da-equipe.service'
import {
  AcoesDaEquipeController,
  ConversasController,
  MetasDePessoaController,
  MinhasMetasController,
} from './metas.controller'
import { MetasService } from './metas.service'
import { PessoasController } from './pessoas.controller'
import { PessoasService } from './pessoas.service'

/**
 * As DUAS telas de pessoa, no mesmo módulo e com chaves diferentes.
 *
 * `PessoasController` (`config`) é *Usuários e acessos*: login, perfil,
 * ativação. `EquipeController` (`pessoas.gerir`) é *Equipe*: ficha, contrato,
 * férias, documentos, banco de horas e **salário**.
 *
 * Mesmo módulo porque compartilham `pessoas` como tabela e o conceito de
 * desativação; chaves diferentes porque os públicos são diferentes, e juntar
 * as duas telas poria salário e permissão na mesma tela.
 */
/**
 * A segunda fatia acrescenta TRÊS controladores e um serviço, e eles são
 * daqui: meta e conversa 1:1 são RH, atrás de `pessoas.gerir`, sobre as
 * mesmas `fichas_de_pessoa`.
 *
 * `MinhasMetasController` é o único **sem** `@Exige` — é a tela que todo
 * perfil tem, e ela devolve as metas de quem pediu, achadas por
 * `pessoa_id = ator`. Ela mora aqui, e não num módulo próprio, porque o
 * serviço é o mesmo: separá-la daria duas instâncias de `MetasService` e dois
 * lugares para corrigir a definição de um indicador.
 */
@Module({
  // O acesso por e-mail (ADR 2026-11-16): o convite na criação, o reenvio, a
  // redefinição pela admin e a troca de e-mail pelo `PATCH`.
  imports: [AcessoPorEmailModule],
  controllers: [
    PessoasController,
    EquipeController,
    MetasDePessoaController,
    MinhasMetasController,
    ConversasController,
    // As ações da equipe do detalhe do KPI (ADR 2026-12-06): `MetaDePessoa`
    // montada pelo MESMO serviço da aba Metas, sob `/v1/indicadores`.
    AcoesDaEquipeController,
    GruposDaEquipeController,
  ],
  providers: [
    PessoasService,
    AcessoService,
    EquipeService,
    MetasService,
    GruposDaEquipeService,
    provedorDeRelogio,
  ],
})
export class PessoasModule {}
