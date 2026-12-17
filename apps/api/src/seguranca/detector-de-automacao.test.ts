import { describe, expect, it } from 'vitest'
import {
  AVISO_DE_AUTOMACAO,
  AVISO_DE_IP_RESTRITO,
  DetectorDeAutomacao,
  ipMascarado,
} from './detector-de-automacao'

const LIMITES = {
  escritas: 30,
  janelaDeEscritasMs: 30_000,
  exclusoes: 8,
  janelaDeExclusoesMs: 10_000,
  pausaMs: 15 * 60_000,
  deteccoesParaRestringirIp: 3,
  janelaDeDeteccoesMs: 24 * 60 * 60_000,
  restricaoDeIpMs: 60 * 60_000,
}

const novo = () => new DetectorDeAutomacao(LIMITES)
const escrita = (pessoa: string, agora: number, exclusao = false, ip = '10.0.0.1') => ({
  pessoa,
  ip,
  exclusao,
  agora,
})

describe('DetectorDeAutomacao', () => {
  it('o ritmo de uma pessoa na tela passa: 11 escritas em 30 s (pico medido em produção)', () => {
    const d = novo()
    for (let i = 0; i < 11; i++) expect(d.registrar(escrita('ana', i * 2_700)).tipo).toBe('livre')
  })

  it('a 31ª escrita em 30 s pausa a pessoa, e a pausa vale para toda escrita por 15 min', () => {
    const d = novo()
    for (let i = 0; i < 30; i++) expect(d.registrar(escrita('ana', i * 500)).tipo).toBe('livre')
    const v = d.registrar(escrita('ana', 15_500))
    expect(v).toMatchObject({ tipo: 'pausada', nova: true })
    // Ainda pausada, sem nova detecção (o log sai uma vez).
    expect(d.registrar(escrita('ana', 16_000 + 14 * 60_000))).toMatchObject({
      tipo: 'pausada',
      nova: false,
    })
    // Passados os 15 min, volta.
    expect(d.registrar(escrita('ana', 15_500 + 15 * 60_000 + 1)).tipo).toBe('livre')
  })

  it('a 9ª exclusão em 10 s pausa (a rajada real foi de 30 em 5 s)', () => {
    const d = novo()
    for (let i = 0; i < 8; i++) expect(d.registrar(escrita('ana', i * 200, true)).tipo).toBe('livre')
    expect(d.registrar(escrita('ana', 1_700, true))).toMatchObject({ tipo: 'pausada', nova: true })
  })

  it('a pausa é da PESSOA: outra pessoa da mesma clínica e do mesmo IP segue livre', () => {
    const d = novo()
    for (let i = 0; i < 31; i++) d.registrar(escrita('ana', i * 100))
    expect(d.registrar(escrita('bia', 4_000)).tipo).toBe('livre')
  })

  it('PERSISTÊNCIA: a 3ª detecção do mesmo IP em 24 h restringe o IP por 60 min, para todos', () => {
    const d = novo()
    let t = 0
    // Devolve o veredito que DISPAROU o degrau (o `nova: true` da rajada).
    const rajada = () => {
      let disparou: ReturnType<typeof d.registrar> = { tipo: 'livre' }
      for (let i = 0; i < 41; i++) {
        const v = d.registrar(escrita('ana', (t += 100)))
        if (v.tipo !== 'livre' && v.nova) disparou = v
      }
      t += 16 * 60_000 // passa a pausa
      return disparou
    }
    expect(rajada().tipo).toBe('pausada')
    expect(rajada().tipo).toBe('pausada')
    const terceira = rajada()
    expect(terceira).toMatchObject({ tipo: 'ip-restrito', nova: true })
    // Restrição do IP alcança outra pessoa do mesmo IP...
    expect(d.registrar(escrita('bia', t)).tipo).toBe('ip-restrito')
    // ...mas não outro IP.
    expect(d.registrar(escrita('bia', t, false, '10.0.0.2')).tipo).toBe('livre')
    // E acaba em 60 min.
    expect(d.registrar(escrita('bia', t + 60 * 60_000)).tipo).toBe('livre')
  })

  it('o aviso diz o que aconteceu e o que vem se insistir', () => {
    expect(AVISO_DE_AUTOMACAO).toContain('Por questões de segurança')
    expect(AVISO_DE_AUTOMACAO).toContain('scripts')
    expect(AVISO_DE_AUTOMACAO).toContain('IP será restringido')
    expect(AVISO_DE_IP_RESTRITO).toContain('IP')
  })

  it('o IP vai mascarado para o log (regra 21)', () => {
    expect(ipMascarado('189.12.34.56')).toBe('189.12.x.x')
    expect(ipMascarado('::ffff:189.12.34.56')).toBe('189.12.x.x')
    expect(ipMascarado('2804:14c:5b81:8:1::9')).toBe('2804:14c:…')
    expect(ipMascarado('')).toBe('?')
  })

  it('DESBLOQUEIO: lista o que vale, libera um pelo id e zera as contagens dele', () => {
    let n = 0
    const d = new DetectorDeAutomacao(LIMITES, () => `id-${n++}`)
    for (let i = 0; i <= 30; i++) d.registrar(escrita('c1:ana', i * 10))
    for (let i = 0; i <= 30; i++) d.registrar(escrita('c1:bia', i * 10, false, '10.0.0.9'))
    const lista = d.bloqueios(400)
    expect(lista).toEqual([
      { tipo: 'pessoa', id: 'id-0', clinicaId: 'c1', pessoaId: 'ana', ate: 300 + 15 * 60_000 },
      { tipo: 'pessoa', id: 'id-1', clinicaId: 'c1', pessoaId: 'bia', ate: 300 + 15 * 60_000 },
    ])
    expect(d.liberar('id-0')).toMatchObject({ tipo: 'pessoa', pessoaId: 'ana' })
    expect(d.liberar('id-0')).toBeNull()
    // Liberada, volta LIVRE e sem herdar a rajada: 30 escritas seguidas passam.
    for (let i = 0; i < 30; i++) expect(d.registrar(escrita('c1:ana', 500 + i)).tipo).toBe('livre')
    expect(d.registrar(escrita('c1:bia', 500)).tipo).toBe('pausada')
    expect(d.bloqueios(600).map((b) => b.id)).toEqual(['id-1'])
  })

  it('DESBLOQUEIO do IP: libera e zera as detecções — a pausa seguinte não restringe de novo', () => {
    const d = novo()
    let t = 0
    const rajada = () => {
      for (let i = 0; i <= 30; i++) d.registrar(escrita('c1:ana', (t += 10)))
      t += 16 * 60_000
    }
    rajada()
    rajada()
    rajada()
    const [ip] = d.bloqueios(t - 15 * 60_000)
    expect(ip).toMatchObject({ tipo: 'ip', ip: '10.0.0.1', clinicaId: 'c1' })
    expect(d.registrar(escrita('c1:bia', t)).tipo).toBe('ip-restrito')
    expect(d.liberar(ip!.id)).toMatchObject({ tipo: 'ip' })
    expect(d.registrar(escrita('c1:bia', t)).tipo).toBe('livre')
    rajada()
    expect(d.bloqueios(t - 16 * 60_000 + 1)).toMatchObject([{ tipo: 'pessoa' }])
  })

  it('liberarTudo desfaz pausas e restrições e diz quantas havia', () => {
    const d = novo()
    for (let i = 0; i <= 30; i++) d.registrar(escrita('c1:ana', i))
    for (let i = 0; i <= 30; i++) d.registrar(escrita('c2:suporte', i, false, '10.0.0.7'))
    expect(d.bloqueios(100)).toMatchObject([{ pessoaId: 'ana' }, { clinicaId: 'c2', pessoaId: null }])
    expect(d.liberarTudo(100)).toBe(2)
    expect(d.bloqueios(100)).toEqual([])
    expect(d.registrar(escrita('c1:ana', 101)).tipo).toBe('livre')
  })
})
