import { ArrowUp } from 'lucide-react';
import type { HomeContact } from '@/types/home';
import { CONTACT_ICONS } from '@/lib/site/contactIcons';
import Button from '@/components/ui/Button';
import Reveal from '@/components/ui/Reveal';
import SectionHeading from '@/components/ui/SectionHeading';
import styles from './index.module.css';

/** 联系：社交卡片（配置来自后台「首页信息管理」）+ CTA */
export default function ContactSection({ contacts }: { contacts: HomeContact[] }) {
  // 邮件 CTA 只认「图标=邮件且链接可发信」的那条，没有就不渲染
  const mailContact = contacts.find((contact) => contact.icon === 'email' && /^mailto:/i.test(contact.href));

  return (
    <section className="section" id="contact">
      <Reveal>
        <SectionHeading hash="#" title="contact" path="~/socials --list" />
      </Reveal>

      {contacts.length > 0 && (
        <div className={styles.grid}>
          {contacts.map((contact) => {
            const Icon = CONTACT_ICONS[contact.icon];
            const cardBody = (
              <>
                <div className={styles.icon}>
                  <Icon size={22} strokeWidth={1.8} />
                </div>
                <div className={styles.name}>{contact.name}</div>
                <div className={styles.value}>{contact.value}</div>
              </>
            );

            return (
              <Reveal key={contact.id}>
                {contact.href ? (
                  <a className={styles.card} href={contact.href}>
                    {cardBody}
                  </a>
                ) : (
                  <div className={`${styles.card} ${styles.staticCard}`}>{cardBody}</div>
                )}
              </Reveal>
            );
          })}
        </div>
      )}

      <Reveal>
        <div className="cta-row">
          {mailContact && (
            <Button variant="primary" href={mailContact.href}>
              $ send_mail --to suhua
            </Button>
          )}
          <Button href="#top">
            返回顶部 <ArrowUp size={14} strokeWidth={2} />
          </Button>
        </div>
      </Reveal>
    </section>
  );
}
