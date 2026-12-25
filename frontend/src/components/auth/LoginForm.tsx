import { Alert, Button, Form, Input, Typography } from 'antd';
import React, { useEffect } from 'react';
import { LogIn, ShieldCheck } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { shouldShowDemoAccounts } from './demoMode';

const DEMO_ACCOUNTS = [
  { label: '管理员', username: 'admin', password: 'admin123', hint: '户型、类型与策略配置' },
  { label: '家庭成员', username: 'member', password: 'member123', hint: '设备控制、场景与助手' },
  { label: '访客', username: 'guest', password: 'guest123', hint: '仅客厅灯与窗帘' },
] as const;

interface LoginFormProps {
  compact?: boolean;
  onSuccess?: () => void;
  onCancel?: () => void;
}

export const LoginForm: React.FC<LoginFormProps> = ({ compact = false, onSuccess, onCancel }) => {
  const login = useAuthStore((state) => state.login);
  const loading = useAuthStore((state) => state.loading);
  const error = useAuthStore((state) => state.error);
  const sessionNotice = useAuthStore((state) => state.sessionNotice);
  const clearError = useAuthStore((state) => state.clearError);
  const [form] = Form.useForm<{ username: string; password: string }>();
  const showDemoAccounts = typeof window !== 'undefined' && shouldShowDemoAccounts(window.location.search);

  useEffect(() => () => clearError(), [clearError]);

  const handleFinish = async (values: { username: string; password: string }) => {
    const ok = await login(values.username, values.password);
    if (ok) onSuccess?.();
  };

  const fillAccount = (username: string, password: string) => {
    form.setFieldsValue({ username, password });
    clearError();
  };

  return (
    <div className={`login-form-shell ${compact ? 'compact' : ''}`}>
      {!compact && (
        <div className="login-form-heading">
          <div className="login-mark" aria-hidden="true">
            <ShieldCheck size={24} />
          </div>
          <Typography.Title level={3}>登录灵境智居</Typography.Title>
          <Typography.Text type="secondary">按家庭角色进入空间工作台与设备控制</Typography.Text>
        </div>
      )}

      {sessionNotice && !error && <Alert type="info" showIcon message={sessionNotice} />}
      {error && <Alert type="error" showIcon message={error} />}

      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => void handleFinish(values)}
        onValuesChange={() => {
          if (error) clearError();
        }}
      >
        <Form.Item label="账号" name="username" rules={[{ required: true, message: '请输入账号' }]}>
          <Input size="large" autoComplete="username" placeholder="请输入账号" />
        </Form.Item>
        <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
          <Input.Password size="large" autoComplete="current-password" placeholder="请输入密码" />
        </Form.Item>
        <div className="login-actions">
          {onCancel && (
            <Button size="large" onClick={onCancel} disabled={loading}>
              取消
            </Button>
          )}
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            loading={loading}
            icon={<LogIn size={15} />}
            block
          >
            登录
          </Button>
        </div>
      </Form>

      {showDemoAccounts && (
        <div className="demo-account-list" aria-label="演示账号提示">
          <div className="demo-account-title">演示账号（点击填充）</div>
          {DEMO_ACCOUNTS.map((account) => (
            <button
              key={account.username}
              type="button"
              className="demo-account-row"
              onClick={() => fillAccount(account.username, account.password)}
            >
              <span className="demo-account-role">{account.label}</span>
              <code>{account.username} / {account.password}</code>
              <span className="demo-account-hint">{account.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
