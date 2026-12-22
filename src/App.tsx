/* Main App Component - Handles routing (using react-router-dom), query client and other providers - use this file to add all routes */
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from '@/components/ui/toaster'
import { Toaster as Sonner } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider, useAuth } from './hooks/use-auth'
import Index from './pages/Index'
import Login from './pages/Login'
import LeadDetail from './pages/LeadDetail'
import Usuarios from './pages/Usuarios'
import Painel from './pages/Painel'
import Cadastro from './pages/Cadastro'
import Importar from './pages/Importar'
import Produtos from './pages/Produtos'
import Politica from './pages/Politica'
import Listas from './pages/Listas'
import Aprovacoes from './pages/Aprovacoes'
import Passagens from './pages/Passagens'
import AgenteContexto from './pages/AgenteContexto'
import ComercialRetorno from './pages/ComercialRetorno'
import Metricas from './pages/Metricas'
import McpKeys from './pages/McpKeys'
import Conectores from './pages/Conectores'
import Formularios from './pages/Formularios'
import FormularioPublico from './pages/FormularioPublico'
import NotFound from './pages/NotFound'
import Layout from './components/Layout'

// ONLY IMPORT AND RENDER WORKING PAGES, NEVER ADD PLACEHOLDER COMPONENTS OR PAGES IN THIS FILE
// AVOID REMOVING ANY CONTEXT PROVIDERS FROM THIS FILE (e.g. TooltipProvider, Toaster, Sonner)

const Protected = ({ children }: { children: React.ReactNode }) => {
  const { isAuthenticated, loading } = useAuth()
  if (loading) return <div className="p-8 text-center text-muted-foreground">Carregando...</div>
  return isAuthenticated ? <>{children}</> : <Navigate to="/login" replace />
}

const App = () => (
  <BrowserRouter>
    <TooltipProvider>
      <AuthProvider>
        <Toaster />
        <Sonner />
        <Routes>
          <Route element={<Layout />}>
            <Route
              path="/"
              element={
                <Protected>
                  <Index />
                </Protected>
              }
            />
            <Route path="/login" element={<Login />} />
            <Route
              path="/leads/:id"
              element={
                <Protected>
                  <LeadDetail />
                </Protected>
              }
            />
            <Route
              path="/usuarios"
              element={
                <Protected>
                  <Usuarios />
                </Protected>
              }
            />
            <Route
              path="/painel"
              element={
                <Protected>
                  <Painel />
                </Protected>
              }
            />
            <Route
              path="/cadastro"
              element={
                <Protected>
                  <Cadastro />
                </Protected>
              }
            />
            <Route
              path="/importar"
              element={
                <Protected>
                  <Importar />
                </Protected>
              }
            />
            <Route
              path="/produtos"
              element={
                <Protected>
                  <Produtos />
                </Protected>
              }
            />
            <Route
              path="/politica"
              element={
                <Protected>
                  <Politica />
                </Protected>
              }
            />
            <Route
              path="/listas"
              element={
                <Protected>
                  <Listas />
                </Protected>
              }
            />
            <Route
              path="/aprovacoes"
              element={
                <Protected>
                  <Aprovacoes />
                </Protected>
              }
            />
            <Route
              path="/agente"
              element={
                <Protected>
                  <AgenteContexto />
                </Protected>
              }
            />
            <Route
              path="/passagens"
              element={
                <Protected>
                  <Passagens />
                </Protected>
              }
            />
            <Route
              path="/comercial-retorno"
              element={
                <Protected>
                  <ComercialRetorno />
                </Protected>
              }
            />
            <Route
              path="/metricas"
              element={
                <Protected>
                  <Metricas />
                </Protected>
              }
            />
            <Route
              path="/mcp-chaves"
              element={
                <Protected>
                  <McpKeys />
                </Protected>
              }
            />
            <Route
              path="/conectores"
              element={
                <Protected>
                  <Conectores />
                </Protected>
              }
            />
            <Route
              path="/formularios"
              element={
                <Protected>
                  <Formularios />
                </Protected>
              }
            />
            {/* ADD ALL CUSTOM ROUTES MUST BE ADDED HERE */}
          </Route>
          {/* PUBLICO: fora do Layout e sem login. E a pagina que o cliente preenche. */}
          <Route path="/f/:token" element={<FormularioPublico />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </AuthProvider>
    </TooltipProvider>
  </BrowserRouter>
)

export default App
