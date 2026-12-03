import { RelogioDoSistema } from '@fir/domain'
import { Worker } from 'bullmq'
import { BancoService } from '../banco/banco.service'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes } from '../integracoes/cofre-de-integracoes'
import { JOB_TESTAR_INTEGRACAO } from '../integracoes/jobs'
import { AgendaDoMedx } from '../integracoes/medx/agenda-do-medx'
import { FaturamentoDoMedx } from '../integracoes/medx/faturamento-do-medx'
import { LeitorDoMedx, RITMO_DO_MEDX } from '../integracoes/medx/leitor-do-medx'
import { RetencaoDoMedx } from '../integracoes/medx/retencao-do-medx'
import { RitmoDaContaDoMedx } from '../integracoes/medx/ritmo-da-conta'
import { SupressaoDeAgendaExterna } from '../integracoes/supressao-de-agenda-externa'
import { baseDoMedxDoAmbiente, criarTransporte } from '../integracoes/medx/transporte'
import { TesteDeConexao } from '../integracoes/teste-de-conexao'
import type { ClinicaId } from '../banco/clinica-id'
import { criarBaixador } from './baixar-feed'
import {
  JOB_FATURAMENTO,
  JOB_RETENCAO_DO_MEDX,
  JOB_UMA,
  NOME_DA_FILA_AGENDA,
  agendarRepeticao,
  novaConexaoRedis,
  novaFilaDaAgenda,
} from './fila-agenda'
import { SincronizacaoDaAgenda } from './sincronizacao'

/**
 * O processo que lê a agenda das clínicas (ADR 0019).
 *
 * Processo PRÓPRIO, não a API: ele precisa de saída para a internet, e a API
 * mora numa rede sem rota de saída. E o conteúdo de fora é interpretado aqui,
 * longe do processo que serve o balcão.
 *
 * O log carrega só contagens e ids de clínica — nunca título, nome ou link.
 */
async function main(): Promise<void> {
  const conexao = novaConexaoRedis()
  const fila = novaFilaDaAgenda(conexao)
  await agendarRepeticao(fila)

  const banco = new BancoService()
  // A integração com o MedX (spec integracao-medx). A privada e a base são
  // lidas NA SUBIDA: produção sem elas cai aqui, não no primeiro teste. Um
  // leitor só: a sessão (JWT em memória) serve ao teste e à agenda.
  const abertura = AberturaDeIntegracoes.doAmbiente()
  const leitorDoMedx = new LeitorDoMedx(criarTransporte({ base: baseDoMedxDoAmbiente() }), Date.now, RITMO_DO_MEDX)
  // O pepper das impressões (R1, R5, R8) também é lido na subida.
  const impressoes = ImpressoesDeIntegracoes.doAmbiente()
  const testeDeConexao = new TesteDeConexao(banco, abertura, leitorDoMedx, impressoes)
  // O ritmo das rodadas por conta do MedX (SG R-1): um só no processo, para
  // escalonar as clínicas da mesma conta entre si.
  const ritmoDaConta = new RitmoDaContaDoMedx()
  const sincronizacao = new SincronizacaoDaAgenda(
    banco,
    new RelogioDoSistema(),
    criarBaixador(),
    new AgendaDoMedx(banco, abertura, leitorDoMedx, impressoes, ritmoDaConta),
    new SupressaoDeAgendaExterna(impressoes),
  )
  // O MESMO ritmo da agenda: as rodadas de agenda e de faturamento da mesma
  // conta são escalonadas e limitadas juntas (SG R-1).
  const faturamento = new FaturamentoDoMedx(banco, abertura, leitorDoMedx, new RelogioDoSistema(), impressoes, ritmoDaConta)
  const retencao = new RetencaoDoMedx(banco)

  const worker = new Worker(
    NOME_DA_FILA_AGENDA,
    async (job) => {
      if (job.name === JOB_TESTAR_INTEGRACAO) {
        // Só ids no payload (S-1). O id é conferido contra `clinicas` antes de virar contexto.
        const clinicaId = String((job.data as { clinicaId?: unknown }).clinicaId ?? '')
        const r = await banco.semIsolamentoDeClinica<{ id: string }>(
          'SELECT id FROM clinicas WHERE id::text = $1 AND ativa',
          [clinicaId],
        )
        if (r.rows[0] === undefined) return { tipo: 'sem-clinica' }
        // `as`: o id acabou de ser conferido contra `clinicas`, a raiz do tenancy.
        const res = await testeDeConexao.executar(clinicaId as ClinicaId)
        console.log(`[integracoes] teste da clínica ${clinicaId}: ${res}`)
        return { tipo: res }
      }
      if (job.name === JOB_FATURAMENTO) {
        // Uma clínica de cada vez; a que falha não impede as outras (cada uma
        // grava o próprio erro). Sem faturamento ligado, `lerClinica` sai sem rede.
        const r = await banco.semIsolamentoDeClinica<{ id: string; fuso: string }>(
          'SELECT id, fuso FROM clinicas WHERE ativa ORDER BY id',
        )
        let lidas = 0
        let falhas = 0
        for (const { id, fuso } of r.rows) {
          // `as`: o id vem de `clinicas`, a raiz do tenancy.
          const res = await faturamento.lerClinica(id as ClinicaId, fuso)
          if (res.tipo === 'ok') lidas++
          if (res.tipo === 'falhou') falhas++
        }
        console.log(`[faturamento] rodada: ${lidas} clínica(s) lida(s), ${falhas} falha(s)`)
        return { lidas, falhas }
      }
      if (job.name === JOB_RETENCAO_DO_MEDX) {
        // Toda clínica, ativa ou não: a retenção vale também para a desativada.
        // Uma de cada vez; a que falha não impede as outras. Só contagens no log.
        const r = await banco.semIsolamentoDeClinica<{ id: string }>('SELECT id FROM clinicas ORDER BY id')
        const soma = { catalogo: 0, posses: 0, leituras: 0, historicos: 0, vinculos: 0, contas: 0, alertas: 0 }
        let falhas = 0
        for (const { id } of r.rows) {
          try {
            // `as`: o id vem de `clinicas`, a raiz do tenancy.
            const n = await retencao.aplicarNaClinica(id as ClinicaId)
            for (const k of Object.keys(soma) as (keyof typeof soma)[]) soma[k] += n[k]
          } catch (erro) {
            falhas++
            console.error(`[medx] retenção da clínica ${id} falhou:`, erro instanceof Error ? erro.message : 'erro')
          }
        }
        console.log(
          `[medx] retenção: catálogo ${soma.catalogo}, posses ${soma.posses}, leituras ${soma.leituras}, ` +
            `históricos ${soma.historicos}, vínculos ${soma.vinculos}, contas ${soma.contas}, alertas ${soma.alertas}; ${falhas} falha(s)`,
        )
        return { ...soma, falhas }
      }
      if (job.name === JOB_UMA) {
        const clinicaId = String((job.data as { clinicaId?: unknown }).clinicaId ?? '')
        const r = await banco.semIsolamentoDeClinica<{ fuso: string }>(
          'SELECT fuso FROM clinicas WHERE id = $1 AND ativa',
          [clinicaId],
        )
        const fuso = r.rows[0]?.fuso
        if (fuso === undefined) return { tipo: 'sem-clinica' }
        // `as`: o id acabou de ser conferido contra `clinicas`, a raiz do tenancy.
        const res = await sincronizacao.sincronizarClinica(clinicaId as ClinicaId, fuso)
        console.log(`[agenda] clínica ${clinicaId}: ${res.tipo}`)
        return { tipo: res.tipo }
      }
      const res = await sincronizacao.sincronizarTodas()
      console.log(`[agenda] rodada: ${res.clinicas} clínica(s) com agenda, ${res.falhas} falha(s)`)
      return res
    },
    { connection: conexao, concurrency: 1 },
  )

  worker.on('failed', (job, erro) => {
    console.error(`[agenda] job ${job?.name ?? '?'} falhou:`, erro.message)
  })

  const desligar = async (): Promise<void> => {
    await worker.close()
    await fila.close()
    await conexao.quit()
    await banco.onModuleDestroy()
    process.exit(0)
  }
  process.on('SIGTERM', desligar)
  process.on('SIGINT', desligar)
  console.log('[agenda] worker no ar: agenda a cada 15 min, faturamento de hora em hora, retenção do MedX por dia, e sob demanda')
}

main().catch((erro: unknown) => {
  console.error('[agenda] falha ao iniciar o worker:', erro instanceof Error ? erro.message : erro)
  process.exit(1)
})
