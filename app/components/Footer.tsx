'use client';

import { useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import QRCode from 'react-qr-code';
import GoogleAdsScript from './GoogleAdsScript';

// Footer CSS
import '../styles/Footer.css';

const GOOGLE_REVIEW_URL = 'https://search.google.com/local/writereview?placeid=ChIJV77ibdAVRYYRYCVt8suXPQE';

// Office address - Professional format
const OFFICE_ADDRESS = '3779 W FM 436, Belton, TX 76513';

// TypeScript interfaces
interface FooterLink {
  href: string;
  label: string;
}

interface ContactInfo {
  icon: string;
  label: string;
  value: string;
  href?: string;
}

const Footer = (): React.ReactElement => {
  const currentYear = new Date().getFullYear();
  const [copied, setCopied] = useState(false);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(GOOGLE_REVIEW_URL);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for browsers without clipboard API support
      const textArea = document.createElement('textarea');
      textArea.value = GOOGLE_REVIEW_URL;
      textArea.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(textArea);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const quickLinks: FooterLink[] = [
    { href: '/', label: 'Home' },
    { href: '/about', label: 'About Us' },
    { href: '/services', label: 'Services' },
    { href: '/pricing', label: 'Pricing' },
  ];

  const serviceLinks: FooterLink[] = [
    { href: '/service-area', label: 'Service Area' },
    { href: '/resources', label: 'Resources' },
    { href: '/credentials', label: 'Credentials' },
    { href: '/contact', label: 'Contact' },
    // payment-portal-discoverability-2026-06-22 — surface the
    // customer-facing payment portal in the footer link list so a
    // customer who lands deep in the site can still find it.
    { href: '/pay', label: 'Pay an Invoice' },
    // Google's OAuth verification for the `adwords` scope requires a privacy policy reachable from
    // the site, and the Ads API design document cites this URL. It is a footer link on every page
    // for that reason as much as for the ordinary one.
    { href: '/privacy', label: 'Privacy Policy' },
    // Twilio toll-free verification requires a Terms & Conditions URL with the SMS program terms.
    { href: '/terms', label: 'Terms' },
  ];

  const contactInfo: ContactInfo[] = [
    {
      icon: '📍',
      label: 'Address',
      value: OFFICE_ADDRESS,
    },
    {
      icon: '📞',
      label: 'Phone',
      value: '(833) 842-6971',
      href: 'tel:8338426971',
    },
    {
      icon: '✉️',
      label: 'Email',
      value: 'info@starr-surveying.com',
      href: 'mailto:info@starr-surveying.com',
    },
  ];

  return (
    <footer className="footer">
      {/* ============================================================
          GOOGLE ADS CONVERSION TRACKING – AW-17921491739
          Contact-form conversion label: AW-17921491739/-sTrCMb9xP8bEJuG0eFC
          Source: Google support ticket 5-2885000040495 (Mar 2026)
          Scripts are injected here in the footer and are visible in
          browser DevTools under Sources / Elements / Network.
          ============================================================ */}
      <GoogleAdsScript />

      {/* Angled Top Edge */}
      <div className="footer__angle"></div>
      
      {/* Main Footer Content */}
      <div className="footer__main">
        <div className="footer__container">
          
          {/* Company Info Column */}
          <div className="footer__column footer__column--brand">
            <div className="footer__logo-wrapper">
              <Image 
                src="/logos/starr_surveying_logo_aug_2024_alt.png" 
                alt="Starr Surveying Logo" 
                className="footer__logo"
                width={240}
                height={120}
              />
            </div>
            <p className="footer__tagline">
              Professional land surveying services serving Central Texas with precision and integrity.
            </p>
            <p className="footer__quote">
              &ldquo;Remove not the ancient landmark, which thy fathers have set.&rdquo;
            </p>
            <p className="footer__quote-source">— Proverbs 22:28</p>
          </div>

          {/* Quick Links Column */}
          <div className="footer__column">
            <h3 className="footer__heading">Quick Links</h3>
            <ul className="footer__links">
              {quickLinks.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="footer__link">
                    <span className="footer__link-arrow">›</span>
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Services Column */}
          <div className="footer__column">
            <h3 className="footer__heading">More Info</h3>
            <ul className="footer__links">
              {serviceLinks.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="footer__link">
                    <span className="footer__link-arrow">›</span>
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Contact Column */}
          <div className="footer__column footer__column--contact">
            <h3 className="footer__heading">Contact Us</h3>
            <div className="footer__contact-list">
              {contactInfo.map((info, index) => (
                <div key={index} className="footer__contact-item">
                  <span className="footer__contact-icon">{info.icon}</span>
                  <div className="footer__contact-text">
                    <span className="footer__contact-label">{info.label}</span>
                    {info.href ? (
                      <a href={info.href} className="footer__contact-value footer__contact-value--link">
                        {info.value}
                      </a>
                    ) : (
                      <span className="footer__contact-value">{info.value}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* CTA Button row — quote + pay */}
            <div className="footer__cta-row">
              <Link href="/contact" className="footer__cta">
                Get a Free Quote
              </Link>
              {/* payment-portal-discoverability-2026-06-22 — secondary
                  CTA for existing customers who want to pay their
                  invoice. Sits next to the quote CTA so first-time
                  visitors and returning customers both have a clear
                  call-to-action without one being buried. */}
              <Link href="/pay" className="footer__cta footer__cta--pay">
                Pay an Invoice
              </Link>
            </div>
            
            {/* Licensed Surveyor Info - Below CTA Button */}
            <div className="footer__license">
              <span className="footer__license-label">Licensed Surveyor</span>
              <span className="footer__license-name">Henry S. Maddux, RPLS# 6706</span>
            </div>
          </div>
        </div>

        {/* Google Reviews Section */}
        <div className="footer__reviews-bar">
          <div className="footer__reviews-container">
            <div className="footer__reviews-content">
              <div className="footer__reviews-text">
                <span className="footer__reviews-stars" role="img" aria-label="Rated 5 out of 5 stars">★★★★★</span>
                <div className="footer__reviews-info">
                  <h3 className="footer__reviews-heading">Love our work? Leave us a Google Review!</h3>
                  <p className="footer__reviews-subtext">Your review helps us grow and serve more of Central Texas.</p>
                </div>
              </div>
              <div className="footer__reviews-actions">
                <a
                  href={GOOGLE_REVIEW_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="footer__reviews-link"
                >
                  Write a Review ›
                </a>
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className={`footer__reviews-copy${copied ? ' footer__reviews-copy--copied' : ''}`}
                  aria-label="Copy review link"
                  title="Copy review link"
                >
                  {copied ? (
                    <>
                      <svg className="footer__reviews-copy-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <span>Copied!</span>
                    </>
                  ) : (
                    <>
                      <svg className="footer__reviews-copy-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="9" y="9" width="13" height="13" rx="2" />
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                      </svg>
                      <span>Copy Link</span>
                    </>
                  )}
                </button>
              </div>
            </div>
            <div className="footer__reviews-qr">
              <p className="footer__reviews-qr-label">Scan to review</p>
              <div className="footer__reviews-qr-code">
                <QRCode
                  value={GOOGLE_REVIEW_URL}
                  size={96}
                  bgColor="transparent"
                  fgColor="#FFFFFF"
                  level="M"
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Bar */}
      <div className="footer__bottom">
        <div className="footer__bottom-container">
          <p className="footer__copyright">
            © {currentYear} Starr Surveying. All rights reserved.
          </p>
          <div className="footer__bottom-right">
            <p className="footer__location">
              Professional Land Surveying • Belton, Texas • RPLS# 6706
            </p>
            {/* payment-portal-discoverability-2026-06-22 — quiet
                bottom-bar reminder that an online payment portal
                exists. Sits next to Employee Login since both are
                "you know the URL or you don't" affordances. */}
            <Link href="/pay" className="footer__employee-link footer__employee-link--pay">
              Pay Invoice →
            </Link>
            <Link href="/admin/login" className="footer__employee-link">
              Employee Login
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
};

export default Footer;