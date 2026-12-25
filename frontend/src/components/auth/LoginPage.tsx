import { Card } from 'antd';
import React from 'react';
import { Home, Layers3, Sparkles } from 'lucide-react';
import { LoginForm } from './LoginForm';

export const LoginPage: React.FC = () => (
  <main className="login-page">
    <section className="login-hero" aria-label="产品介绍">
      <div className="login-brand">
        <div className="brand-icon-box"><Home size={17} /></div>
        <span>LuminaHome 灵境智居</span>
      </div>
      <h1>让空间、设备与策略<br />在同一张图里协同。</h1>
      <p>实时同步设备状态，编辑三维户型，编排场景与环境策略。</p>
      <div className="login-feature-grid">
        <div><Layers3 size={17} /><span>3D / 2D 双视图工作台</span></div>
        <div><Sparkles size={17} /><span>环境自适应与智能管家</span></div>
      </div>
    </section>
    <Card className="login-card" bordered={false}>
      <LoginForm />
    </Card>
  </main>
);
