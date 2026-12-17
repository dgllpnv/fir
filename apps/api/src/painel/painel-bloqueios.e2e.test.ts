import { Logger } from '@nestjs/common'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { AppModule } from '../app.module'
import { hashDeSenha } from '../autenticacao/senha'
import {
  apagarClinicaDeTeste,
  apagarOperadorDeTeste,
  declararAtorSistema,
} from '../banco/limpeza-de-teste'
import { registrarCookie } from '../main'
import { LIMITES_DE_AUTOMACAO, reiniciarDetectorDeAutomacao } from '../seguranca/automacao.guard'

/**
 * **Painel interno › Bloqueios**: o desbloqueio do detector de uso
 * automatizado. O detector é preenchido direto (a rajada pela API está em
 * `seguranca/automacao.e2e.test.ts`); o que se prova aqui é a ROTA — quem
 * alcança, o que ela mostra e o que ela desfaz.
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'

const SENHA_OP = 'quatro-pedras-no-caminho'
const sufixo = randomBytes(4).toString('hex')
const USUARIO_OP = `bloq.${sufixo}`

const REAIS = { ...LIMITES_DE_AUTOMACAO, escritas: 30, deteccoesParaRestringirIp: 3 }

let app: NestFastifyApplication
let migrate: pg.Client
let operador: string
let painel: string
let clinica: { id: string; admin: { id: string } }

const http = () => request(app.getHttpServer())
const paresDe = (r: { headers: Record<string, string> }): string => {
  const v = r.headers['set-cookie'] as unknown
  const lista = Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? [v] : []
  return lista.map((c) => c.split(';')[0]!).join('; ')
}

/** Uma rajada de 31 escritas: pausa a pessoa (e, na 3ª do mesmo IP, restringe o IP). */
const rajada = (
  d: ReturnType<typeof reiniciarDetectorDeAutomacao>,
  pessoa: string,
  ip: string,
  t0: number,
) => {
  for (let i = 0; i <= 30; i++) d.registrar({ pessoa, ip, exclusao: false, agora: t0 + i })
}

beforeAll(async () => {
  migrate = new pg.Client({ connectionString: URL_MIG })
  await migrate.connect()
  await declararAtorSistema(migrate)
  operador = (
    await migrate.query<{ id: string }>(
      `INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', $2) RETURNING id`,
      [USUARIO_OP, await hashDeSenha(SENHA_OP)],
    )
  ).rows[0]!.id

  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile()
  app = mod.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  await registrarCookie(app)
  await app.init()
  await app.getHttpAdapter().getInstance().ready()

  painel = paresDe(
    await http()
      .post('/v1/superadmin/entrar')
      .send({ usuario: USUARIO_OP, senha: SENHA_OP })
      .expect(200),
  )
  clinica = (
    await http()
      .post('/v1/superadmin/clinicas')
      .set('Cookie', painel)
      .send({
        codigo: `blq${sufixo}`,
        nome: 'Clínica Bloqueada',
        fuso: 'America/Bahia',
        admin: { nome: 'Dra. Helena', usuario: 'helena' },
      })
      .expect(201)
  ).body
})

afterEach(() => {
  reiniciarDetectorDeAutomacao()
  vi.restoreAllMocks()
})

afterAll(async () => {
  reiniciarDetectorDeAutomacao()
  await declararAtorSistema(migrate)
  await apagarClinicaDeTeste(migrate, clinica.id)
  await migrate.query('DELETE FROM tentativas_de_operador WHERE identificador = $1', [USUARIO_OP])
  await apagarOperadorDeTeste(migrate, operador)
  await migrate.end()
  await app.close()
})

describe('/v1/superadmin/bloqueios: desbloquear é tão fácil quanto bloquear', () => {
  it('sem sessão do painel é 404, nas três rotas', async () => {
    await http().get('/v1/superadmin/bloqueios').expect(404)
    await http().post(`/v1/superadmin/bloqueios/${randomUUID()}/liberar`).expect(404)
    await http().post('/v1/superadmin/bloqueios/liberar-todos').expect(404)
  })

  it('lista a pessoa pausada pelo NOME e o IP restrito MASCARADO, com a clínica', async () => {
    const d = reiniciarDetectorDeAutomacao(REAIS)
    const agora = Date.now()
    rajada(d, `${clinica.id}:${clinica.admin.id}`, '189.40.12.34', agora)
    // Três detecções de outro IP restringem o IP.
    for (let k = 0; k < 3; k++) rajada(d, `${clinica.id}:outra-${k}`, '200.1.2.3', agora)

    const r = await http().get('/v1/superadmin/bloqueios').set('Cookie', painel).expect(200)
    const pessoa = r.body.itens.find((b: { pessoa: string | null }) => b.pessoa === 'Dra. Helena')
    expect(pessoa).toMatchObject({ tipo: 'pessoa', clinica: 'Clínica Bloqueada', ip: null })
    const ip = r.body.itens.find((b: { tipo: string }) => b.tipo === 'ip')
    expect(ip).toMatchObject({ ip: '200.1.x.x', clinica: 'Clínica Bloqueada', pessoa: null })
    expect(JSON.stringify(r.body)).not.toContain('200.1.2.3')
    expect(Date.parse(ip.ate)).toBeGreaterThan(agora)
  })

  it('"Liberar" desfaz UM bloqueio, registra no log com o operador, e o 2º clique é 404', async () => {
    const d = reiniciarDetectorDeAutomacao(REAIS)
    const pessoa = `${clinica.id}:${clinica.admin.id}`
    rajada(d, pessoa, '189.40.12.34', Date.now())
    expect(d.registrar({ pessoa, ip: '189.40.12.34', exclusao: false, agora: Date.now() }).tipo).toBe(
      'pausada',
    )
    const logs = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)

    const [b] = (await http().get('/v1/superadmin/bloqueios').set('Cookie', painel)).body.itens
    await http().post(`/v1/superadmin/bloqueios/${b.id}/liberar`).set('Cookie', painel).expect(204)

    expect(d.registrar({ pessoa, ip: '189.40.12.34', exclusao: false, agora: Date.now() }).tipo).toBe(
      'livre',
    )
    const linhas = logs.mock.calls.map((x) => String(x[0]))
    expect(linhas.some((l) => l.includes('Bloqueio liberado pelo painel') && l.includes(USUARIO_OP))).toBe(
      true,
    )
    await http().post(`/v1/superadmin/bloqueios/${b.id}/liberar`).set('Cookie', painel).expect(404)
  })

  it('"Liberar todos" desfaz tudo e diz quantos havia', async () => {
    const d = reiniciarDetectorDeAutomacao(REAIS)
    rajada(d, `${clinica.id}:a`, '10.0.0.1', Date.now())
    rajada(d, `${clinica.id}:b`, '10.0.0.2', Date.now())
    const r = await http()
      .post('/v1/superadmin/bloqueios/liberar-todos')
      .set('Cookie', painel)
      .expect(200)
    expect(r.body).toEqual({ liberados: 2 })
    const lista = await http().get('/v1/superadmin/bloqueios').set('Cookie', painel).expect(200)
    expect(lista.body.itens).toEqual([])
  })

  it('id que não é uuid é 400, não 500', async () => {
    await http().post('/v1/superadmin/bloqueios/x/liberar').set('Cookie', painel).expect(400)
  })
})
