import { Routes, Route } from "react-router-dom";
import Layout from "./components/Layout";
import Dashboard from "./pages/Dashboard";
import CameraDiscovery from "./pages/CameraDiscovery";
import AddCamera from "./pages/AddCamera";
import TestCamera from "./pages/TestCamera";
import CameraList from "./pages/CameraList";
import Settings from "./pages/Settings";
import Logs from "./pages/Logs";

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="discover" element={<CameraDiscovery />} />
        <Route path="add" element={<AddCamera />} />
        <Route path="test" element={<TestCamera />} />
        <Route path="cameras" element={<CameraList />} />
        <Route path="settings" element={<Settings />} />
        <Route path="logs" element={<Logs />} />
      </Route>
    </Routes>
  );
}
