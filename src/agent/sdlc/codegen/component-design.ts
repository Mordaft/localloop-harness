import type { ComponentNode } from '../../sdlc-state'

export interface ComponentDesignResult {
  approachName: string
  description: string
  contracts: Array<{ name: string; schema: string }>
  tradeOffAnalysis: string
}

export type ComponentDesignPresetProvider = (comp: ComponentNode, standard: string) => ComponentDesignResult | null
let customDesignPresetProvider: ComponentDesignPresetProvider | null = null

/**
 * Permite registrar proveedores externos de diseño técnico (ej. fixtures en suites de prueba)
 * evitando contaminar el generador de diseño de producción.
 */
export function registerComponentDesignPresetProvider(provider: ComponentDesignPresetProvider | null): void {
  customDesignPresetProvider = provider
}

/**
 * Genera la propuesta de diseño técnico de Clean Architecture según el rol y tipo de componente
 */
export function generateComponentDesign(
  comp: ComponentNode,
  standard: string,
): ComponentDesignResult {
  if (customDesignPresetProvider) {
    const preset = customDesignPresetProvider(comp, standard)
    if (preset) return preset
  }

  const isTransition =
    comp.targetState === 'TRANSITION' ||
    comp.id.includes('adapter') ||
    comp.name.toLowerCase().includes('adapter') ||
    comp.name.toLowerCase().includes('transic')

  const pascalId =
    comp.id
      .split(/[^a-zA-Z0-9]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join('') || 'Component'

  return {
    approachName: isTransition
      ? `Strangler Fig / Transition Adapter (${standard})`
      : `Modular Component Service (${standard})`,
    description: isTransition
      ? `Adaptador de transición y fachada de integración para ${comp.name} (${comp.description}) conforme a ${standard}.`
      : `Servicio y módulo tipado para ${comp.name} (${comp.description}) conforme a ${standard}.`,
    contracts: [
      {
        name: `I${pascalId}Service`,
        schema: `openapi: "3.1.0"
info:
  title: "${comp.name} (${comp.id}) Interface Contract"
  version: "1.0.0"
x-localloop-component:
  id: "${comp.id}"
  interfaceName: "I${pascalId}Service"
  standard: "${standard}"
components:
  schemas:
    ${pascalId}Item:
      type: object
      required: [id, title, payload, createdAt]
      properties:
        id: { type: string }
        title: { type: string }
        payload: { type: object, additionalProperties: true }
        createdAt: { type: string, format: date-time }
    ${pascalId}Input:
      type: object
      required: [action, payload]
      properties:
        action: { type: string }
        payload: { type: object, additionalProperties: true }
    ${pascalId}Output:
      type: object
      required: [success, executedAt]
      properties:
        success: { type: boolean }
        executedAt: { type: string, format: date-time }
        resultData: {}
        items:
          type: array
          items: { $ref: "#/components/schemas/${pascalId}Item" }
x-operations:
  execute:
    input: "${pascalId}Input"
    output: "${pascalId}Output"
  listItems:
    output: "${pascalId}Item[]"
  getState:
    output:
      type: object
      properties:
        status: { type: string }
        count: { type: integer }
        lastUpdatedAt: { type: string, nullable: true }`,
      },
    ],
    tradeOffAnalysis: isTransition
      ? 'Desacopla la integración con sistemas o pasarelas externas mediante un puerto tipado para evolución progresiva sin despliegue Big-Bang.'
      : 'Alta cohesión interna con contratos TypeScript explícitos y dependencias Fin-Inicio verificadas.',
  }
}
