import { EnhancedAdminDashboard } from "@/components/admin/EnhancedAdminDashboard";
import { useAdminAuth } from "@/hooks/useAdminAuth";
import { AdminLogin } from "@/components/AdminLogin";

const AdminDashboard = () => {
  const { isAuthenticated, isLoading: authLoading } = useAdminAuth();

  // Loading state
  if (authLoading) {
    return (
      <div className="container mx-auto py-8 flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading admin access...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AdminLogin />;
  }

  return <EnhancedAdminDashboard />;
};

export default AdminDashboard;