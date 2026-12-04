import { useAuth } from "@/contexts/AuthContext";
import { LogOut, User } from "lucide-react";
import { useNavigate } from "react-router-dom";

interface UserMenuProps {
  name?: string | null;
}

export function UserMenu({ name }: UserMenuProps) {
  const { logout } = useAuth();
  const navigate = useNavigate();

  function handleLogout() {
    logout();
    navigate("/login", { replace: true });
  }

  return (
    <div className="flex items-center gap-3">
      <div className="flex items-center gap-1.5 text-sm text-foreground">
        <User size={14} />
        <span className="hidden sm:inline">{name ?? "user"}</span>
      </div>
      <button
        type="button"
        onClick={handleLogout}
        className="flex items-center gap-1.5 text-xs text-foreground hover:text-foreground transition-colors"
        title="Sign out"
        aria-label="Sign out"
      >
        <LogOut size={14} aria-hidden="true" />
        <span className="hidden sm:inline">Sign out</span>
      </button>
    </div>
  );
}
