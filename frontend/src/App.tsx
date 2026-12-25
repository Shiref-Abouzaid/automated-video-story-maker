import { NavLink, Route, Routes } from "react-router-dom";
import Dashboard from "./pages/Dashboard";
import ProjectWorkspace from "./pages/ProjectWorkspace";
import ReviewExports from "./pages/ReviewExports";
import Connections from "./pages/Connections";
import StoryCandidates from "./pages/StoryCandidates";

const navItems = [
  { to: "/", label: "لوحة التحكم", end: true },
  { to: "/candidates", label: "اقتراحات الحواديت" },
  { to: "/episodes", label: "مساحة العمل" },
  { to: "/review", label: "المراجعة والتصدير" },
  { to: "/connections", label: "الاتصالات والإعدادات" },
];

export default function App() {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-white/10 px-6 py-4 flex items-center justify-between">
        <h1 className="text-lg font-semibold">كان يا مكان — Story Studio</h1>
        <nav className="flex gap-4 text-sm">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `rounded px-3 py-1.5 transition-colors ${isActive ? "bg-violet-600 text-white" : "text-zinc-300 hover:bg-white/5"}`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="flex-1 p-6 max-w-6xl w-full mx-auto">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/candidates" element={<StoryCandidates />} />
          <Route path="/episodes" element={<ProjectWorkspace />} />
          <Route path="/episodes/:id" element={<ProjectWorkspace />} />
          <Route path="/review" element={<ReviewExports />} />
          <Route path="/connections" element={<Connections />} />
        </Routes>
      </main>
    </div>
  );
}
