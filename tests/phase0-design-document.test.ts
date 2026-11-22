import assert from 'node:assert'
import {
  isModelVisionCapable,
  isVisionSupported,
  type LlmConfig,
  defaultLlmConfig,
} from '../src/llm/llm-config'
import {
  messageContentToString,
  estimateMessageTokens,
  type ChatMessage,
} from '../src/llm/llm-client'
import {
  generateP0Markdown,
  parseP0Markdown,
  restoreP0StateFromData,
  resetP0State,
  p0State,
} from '../src/screens/workspace'
import type { Phase0DesignDocument, Phase0ThreeStepData } from '../src/agent/sdlc-state'

console.log('--- Iniciando pruebas de Diseño Gráfico Conceptual / Sistema de Diseño en Fase 0 ---')

// 1. Detección de modelos con capacidad visual (Vision / Multimodal)
console.log('1. Verificando detección de modelos compatibles con visión...')
assert.strictEqual(isModelVisionCapable('llama3.2-vision'), true, 'llama3.2-vision debe soportar visión')
assert.strictEqual(isModelVisionCapable('llama3.2-vision:11b'), true, 'llama3.2-vision:11b debe soportar visión')
assert.strictEqual(isModelVisionCapable('llava:latest'), true, 'llava debe soportar visión')
assert.strictEqual(isModelVisionCapable('llava-phi3'), true, 'llava-phi3 debe soportar visión')
assert.strictEqual(isModelVisionCapable('qwen2.5-vl:7b'), true, 'qwen2.5-vl debe soportar visión')
assert.strictEqual(isModelVisionCapable('minicpm-v:latest'), true, 'minicpm-v debe soportar visión')
assert.strictEqual(isModelVisionCapable('moondream:latest'), true, 'moondream debe soportar visión')
assert.strictEqual(isModelVisionCapable('pixtral-12b'), true, 'pixtral debe soportar visión')
assert.strictEqual(isModelVisionCapable('gpt-4o'), true, 'gpt-4o debe soportar visión')
assert.strictEqual(isModelVisionCapable('gpt-4-vision-preview'), true, 'gpt-4-vision debe soportar visión')
assert.strictEqual(isModelVisionCapable('gemini-1.5-flash'), true, 'gemini debe soportar visión')
assert.strictEqual(isModelVisionCapable('claude-3-5-sonnet'), true, 'claude-3 debe soportar visión')

// Modelos solo texto
assert.strictEqual(isModelVisionCapable('llama3.2'), false, 'llama3.2 (sin sufijo vision) no debe soportar visión')
assert.strictEqual(isModelVisionCapable('codellama:7b'), false, 'codellama no soporta visión')
assert.strictEqual(isModelVisionCapable('deepseek-coder:6.7b'), false, 'deepseek-coder no soporta visión')

// Verificación de configuración y overrides de isVisionSupported
const autoVisionCfg: LlmConfig = {
  ...defaultLlmConfig,
  model: 'llama3.2-vision:11b',
  supportsVision: undefined,
}
assert.strictEqual(isVisionSupported(autoVisionCfg), true, 'Auto-detección con modelo vision')

const forcedOffCfg: LlmConfig = {
  ...defaultLlmConfig,
  model: 'llama3.2-vision:11b',
  supportsVision: false,
}
assert.strictEqual(isVisionSupported(forcedOffCfg), false, 'Override explícito supportsVision = false')

const forcedOnCfg: LlmConfig = {
  ...defaultLlmConfig,
  model: 'llama3.2',
  supportsVision: true,
}
assert.strictEqual(isVisionSupported(forcedOnCfg), true, 'Override explícito supportsVision = true')
console.log('✓ Detección y política de capacidades de visión verificadas con éxito.')

// 2. Carga, Markdown Roundtrip y Persistencia de Diseño Conceptual en Fase 0
console.log('2. Verificando carga y roundtrip en Markdown del Diseño Gráfico Conceptual...')
const sampleDesignDoc: Phase0DesignDocument = {
  name: 'wireframe-tetris-neon.png',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  size: 85400,
  description: 'Wireframe del tablero con estética neón glassmorphism y controles táctiles inferiores',
}

p0State.featureTitle = 'Tetris Neón PWA'
p0State.rawBusinessLanguageText = 'Juego retro con diseño moderno optimizado para smartphones.'
p0State.designDocument = { ...sampleDesignDoc }

const generatedMd = generateP0Markdown(p0State)
assert.ok(
  generatedMd.includes('* **Diseño Conceptual / Sistema de Diseño:** wireframe-tetris-neon.png (image/png) - Wireframe del tablero con estética neón glassmorphism y controles táctiles inferiores'),
  'El Markdown generado debe incluir el documento de diseño gráfico conceptual',
)

// Parsear el Markdown generado para asegurar persistencia y roundtrip
parseP0Markdown(generatedMd)
assert.strictEqual(p0State.designDocument?.name, 'wireframe-tetris-neon.png')
assert.strictEqual(p0State.designDocument?.mimeType, 'image/png')
assert.strictEqual(
  p0State.designDocument?.description,
  'Wireframe del tablero con estética neón glassmorphism y controles táctiles inferiores',
)
console.log('✓ Roundtrip Markdown con documento de diseño verificado con éxito.')

// 3. Restauración y Reset de Estado
console.log('3. Verificando restoreP0StateFromData y resetP0State...')
const phase0DataPayload: Phase0ThreeStepData = {
  step1: {
    featureTitle: 'Portal E-Commerce B2B',
    rawBusinessLanguageText: 'Plataforma para cotizaciones y pedidos mayoristas.',
    designDocument: {
      name: 'design-system-tokens.svg',
      mimeType: 'image/svg+xml',
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      size: 12400,
      description: 'Tokens de diseño y componentes atómicos',
    },
    needsList: [
      { id: 'NEED-1', description: 'Catálogo tipado', expectedImpact: 'Catálogo unificado' },
    ],
  },
  step2: {
    marketStandard: 'C4_AND_CLEAN_ARCHITECTURE',
    currentSituation: { title: 'As-Is', description: 'As-Is', limitationsOrCapabilities: [] },
    desiredSituation: { title: 'To-Be', description: 'To-Be', limitationsOrCapabilities: [] },
  },
  step3: {
    featureComponentMappings: [],
  },
}

restoreP0StateFromData(phase0DataPayload)
assert.strictEqual(p0State.featureTitle, 'Portal E-Commerce B2B')
assert.strictEqual(p0State.designDocument?.name, 'design-system-tokens.svg')
assert.strictEqual(p0State.designDocument?.description, 'Tokens de diseño y componentes atómicos')

// Reset
resetP0State({ preserveBusinessDefinition: false })
assert.strictEqual(p0State.designDocument, null, 'resetP0State debe limpiar el diseño si no se preserva')
console.log('✓ Restauración y reseteo de diseño gráfico verificados con éxito.')

// 4. Mensajería Multimodal y Contexto Base para el LLM
console.log('4. Verificando mensajería multimodal y estimación de tokens con imágenes...')
const multimodalMessages: ChatMessage[] = [
  {
    role: 'system',
    content: 'Eres un asistente SDLC con soporte visual.',
  },
  {
    role: 'user',
    content: [
      { type: 'text', text: 'Analiza el siguiente diseño conceptual junto a la narrativa de negocio:' },
      {
        type: 'image_url',
        image_url: {
          url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        },
      },
    ],
  },
]

const contentString = messageContentToString(multimodalMessages[1].content)
assert.ok(contentString.includes('Analiza el siguiente diseño conceptual'))
assert.ok(contentString.includes('[Imagen:'))

const tokenEstimate = estimateMessageTokens(multimodalMessages)
assert.ok(tokenEstimate > 200, 'La estimación de tokens debe considerar la carga visual de la imagen')
console.log('✓ Mensajería multimodal y estimación de tokens verificadas con éxito.')

console.log('--- Todas las pruebas de Fase 0 (Diseño Gráfico Conceptual y Contexto Base) pasaron exitosamente ---')
